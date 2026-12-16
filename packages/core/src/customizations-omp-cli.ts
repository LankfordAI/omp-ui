// `omp plugin` and `omp skill` CLI wrapper for the Customizations Store (#1641).
// Node only: invokes `omp` via execFile (never shell) with strict argument validation.
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { withoutAgentEnv } from "./child-env";
import { isObject } from "./guards";
import type { OmpConfigRunner } from "./omp-settings";
import { getMarketplacesRegistryPath } from "./paths";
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
const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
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
          env: Object.assign(withoutAgentEnv(opts.env), { NO_COLOR: "1" }),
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

interface StoredMarketplaceEntry {
  name: string;
  sourceUri: string;
  sourceType: string;
  catalogPath: string;
}

function resolveHomeFromEnv(env: NodeJS.ProcessEnv): string {
  return env.HOME || env.USERPROFILE || os.homedir();
}

function expandTildePath(p: string, home: string): string {
  if (p === "~") return home;
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(home, p.slice(2));
  }
  return p;
}

function parseAuthor(value: unknown): string | null {
  const direct = str(value);
  if (direct) return direct;
  if (isObject(value)) return str(value.name);
  return null;
}

function classifyBundledKind(row: Record<string, unknown>): "plugins" | "external_plugins" | null {
  if (row.bundledKind === "plugins" || row.bundledKind === "external_plugins") {
    return row.bundledKind;
  }
  const source = str(row.source);
  if (!source) return null;
  const normalized = source.replace(/^\.\//, "");
  if (normalized.startsWith("plugins/")) return "plugins";
  if (normalized.startsWith("external_plugins/")) return "external_plugins";
  return null;
}

function detectHasLsp(row: Record<string, unknown>): boolean {
  if (row.hasLsp === true || row.has_lsp === true) return true;
  if (typeof row.lspServers === "string" && row.lspServers.trim().length > 0) return true;
  if (isObject(row.lspServers) && Object.keys(row.lspServers).length > 0) return true;
  return false;
}

function collectTags(row: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [row.tags, row.keywords]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const t = str(item);
      if (!t || seen.has(t)) continue;
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function mapPluginCatalogRow(
  row: Record<string, unknown>,
  defaultMarketplace: string,
): OmpPluginCatalogEntry | null {
  const name = str(row.name);
  const marketplace = str(row.marketplace) ?? defaultMarketplace;
  const id = str(row.id) ?? (name && marketplace ? `${name}@${marketplace}` : name);
  if (!id || !name) return null;
  return {
    id,
    name,
    displayName: str(row.displayName ?? row.display_name) ?? name,
    marketplace,
    description: str(row.description) ?? "",
    category: str(row.category),
    author: parseAuthor(row.author),
    version: str(row.version),
    homepage: str(row.homepage),
    bundledKind: classifyBundledKind(row),
    hasLsp: detectHasLsp(row),
    tags: collectTags(row),
  };
}

function filterPluginsByQuery(
  entries: OmpPluginCatalogEntry[],
  query: string | null | undefined,
): OmpPluginCatalogEntry[] {
  const needle = query?.trim().toLowerCase();
  if (!needle) return entries;
  return entries.filter((entry) => {
    if (entry.name.toLowerCase().includes(needle)) return true;
    if (entry.displayName.toLowerCase().includes(needle)) return true;
    if (entry.description.toLowerCase().includes(needle)) return true;
    if (entry.category && entry.category.toLowerCase().includes(needle)) return true;
    return entry.tags.some((t) => t.toLowerCase().includes(needle));
  });
}

async function readBoundedJsonFile(filePath: string): Promise<unknown> {
  const st = await fs.stat(filePath);
  if (!st.isFile() || st.size > MAX_CATALOG_BYTES) return null;
  const raw = await fs.readFile(filePath, "utf8");
  return JSON.parse(raw);
}

async function readMarketplacesRegistryFromDisk(
  env: NodeJS.ProcessEnv,
): Promise<StoredMarketplaceEntry[] | null> {
  const home = resolveHomeFromEnv(env);
  const registryPath = getMarketplacesRegistryPath(env, process.platform, home);
  let parsed: unknown;
  try {
    parsed = await readBoundedJsonFile(registryPath);
  } catch {
    return null;
  }
  if (!isObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.marketplaces)) {
    return null;
  }
  const out: StoredMarketplaceEntry[] = [];
  for (const row of parsed.marketplaces) {
    if (!isObject(row)) continue;
    const name = str(row.name);
    const sourceUri = str(row.sourceUri) ?? str(row.source) ?? "";
    const sourceType = str(row.sourceType) ?? "";
    const catalogPath = str(row.catalogPath) ?? "";
    if (!name) continue;
    out.push({ name, sourceUri, sourceType, catalogPath });
  }
  return out;
}

async function readCatalogPluginsFromDisk(
  entry: StoredMarketplaceEntry,
  env: NodeJS.ProcessEnv,
): Promise<OmpPluginCatalogEntry[] | null> {
  if (!entry.catalogPath) return null;
  const home = resolveHomeFromEnv(env);
  const resolved = expandTildePath(entry.catalogPath, home);
  let parsed: unknown;
  try {
    parsed = await readBoundedJsonFile(resolved);
  } catch {
    return null;
  }
  if (!isObject(parsed) || !Array.isArray(parsed.plugins)) {
    return null;
  }
  const out: OmpPluginCatalogEntry[] = [];
  for (const row of parsed.plugins) {
    if (!isObject(row)) continue;
    const mapped = mapPluginCatalogRow(row, entry.name);
    if (mapped) out.push(mapped);
  }
  return out;
}

function parseMarketplaceListText(stdout: string): OmpMarketplaceSummary[] {
  const cleaned = stdout.replace(ANSI_RE, "");
  if (/No marketplaces configured/i.test(cleaned)) return [];
  const out: OmpMarketplaceSummary[] = [];
  for (const line of cleaned.split(/\r?\n/)) {
    const m = /^\s{2,}(\S+)\s{2,}(.+)$/.exec(line);
    if (!m) continue;
    const name = m[1]?.trim();
    const source = m[2]?.trim() ?? "";
    if (!name) continue;
    out.push({ name, source, pluginCount: null });
  }
  return out;
}

function parseDiscoverPluginsText(stdout: string, marketplace: string): OmpPluginCatalogEntry[] {
  const cleaned = stdout.replace(ANSI_RE, "");
  if (/No plugins available|No plugins found in/i.test(cleaned)) return [];
  const out: OmpPluginCatalogEntry[] = [];
  let current: OmpPluginCatalogEntry | null = null;
  for (const line of cleaned.split(/\r?\n/)) {
    const descMatch = /^ {4}(.+)$/.exec(line);
    if (descMatch && current) {
      const desc = descMatch[1]?.trim() ?? "";
      if (desc) {
        current.description = current.description ? `${current.description} ${desc}` : desc;
      }
      continue;
    }
    const headerMatch = /^ {2}([^\s@]+)(?:@(\S+))?$/.exec(line);
    if (headerMatch) {
      const name = headerMatch[1]!.trim();
      const version = headerMatch[2]?.trim() || null;
      const id = marketplace ? `${name}@${marketplace}` : name;
      current = {
        id,
        name,
        displayName: name,
        marketplace,
        description: "",
        category: null,
        author: null,
        version,
        homepage: null,
        bundledKind: null,
        hasLsp: false,
        tags: [],
      };
      out.push(current);
    } else if (line.trim().length === 0) {
      current = null;
    }
  }
  return out;
}

/** Lists configured omp plugin marketplaces. */
export async function listMarketplaces(
  ctx: OmpCliContext,
  run?: OmpConfigRunner,
): Promise<OmpMarketplaceSummary[]> {
  const env = ctx.env ?? process.env;
  if (!run) {
    const diskEntries = await readMarketplacesRegistryFromDisk(env);
    if (diskEntries !== null) {
      return Promise.all(
        diskEntries.map(async (entry) => {
          const catalog = await readCatalogPluginsFromDisk(entry, env);
          return {
            name: entry.name,
            source: entry.sourceUri,
            pluginCount: catalog ? catalog.length : null,
          };
        }),
      );
    }
  }

  const runner = getRunner(ctx, READ_TIMEOUT_MS, run);
  const stdout = await runner(["plugin", "marketplace", "list"], {
    cwd: resolveCwd(ctx),
    env,
  });
  const parsed = parseJsonOutput(stdout);
  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.marketplaces)
      ? parsed.marketplaces
      : null;

  if (rows !== null) {
    const out: OmpMarketplaceSummary[] = [];
    for (const row of rows) {
      if (!isObject(row)) continue;
      const name = str(row.name);
      if (!name) continue;
      out.push({
        name,
        source: str(row.source) ?? str(row.sourceUri) ?? str(row.repo) ?? str(row.url) ?? "",
        pluginCount: numOrNull(row.pluginCount ?? row.plugin_count ?? row.count),
      });
    }
    return out;
  }

  return parseMarketplaceListText(stdout);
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
  const env = ctx.env ?? process.env;
  const marketplaceFilter =
    req.marketplace && req.marketplace.trim().length > 0
      ? validateSafeArg(req.marketplace, "marketplace")
      : null;

  if (!run) {
    const diskEntries = await readMarketplacesRegistryFromDisk(env);
    if (diskEntries !== null) {
      const filteredEntries = marketplaceFilter
        ? diskEntries.filter((e) => e.name === marketplaceFilter)
        : diskEntries;
      const catalogs = await Promise.all(
        filteredEntries.map((entry) => readCatalogPluginsFromDisk(entry, env)),
      );
      const combined: OmpPluginCatalogEntry[] = [];
      for (const list of catalogs) {
        if (list) combined.push(...list);
      }
      return filterPluginsByQuery(combined, req.query);
    }
  }

  const runner = getRunner(ctx, READ_TIMEOUT_MS, run);
  const args = ["plugin", "discover"];
  if (marketplaceFilter) {
    args.push(marketplaceFilter);
  }

  const stdout = await runner(args, {
    cwd: resolveCwd({ ...ctx, projectCwd: req.projectCwd ?? ctx.projectCwd }),
    env,
  });
  const parsed = parseJsonOutput(stdout);
  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.plugins)
      ? parsed.plugins
      : null;

  let out: OmpPluginCatalogEntry[];
  if (rows !== null) {
    out = [];
    for (const row of rows) {
      if (!isObject(row)) continue;
      const mapped = mapPluginCatalogRow(row, marketplaceFilter ?? "");
      if (mapped) out.push(mapped);
    }
  } else {
    out = parseDiscoverPluginsText(stdout, marketplaceFilter ?? "");
  }

  return filterPluginsByQuery(out, req.query);
}

/** Lists installed omp plugins, with best-effort `upgrade --dry-run` update detection. */
function splitPluginId(id: string): { name: string; marketplace: string } {
  const at = id.lastIndexOf("@");
  if (at > 0 && at < id.length - 1) {
    return { name: id.slice(0, at), marketplace: id.slice(at + 1) };
  }
  return { name: id, marketplace: "" };
}

function parseUpgradeDryRunUpdates(dryStdout: string): Map<string, string> {
  const updatesById = new Map<string, string>();
  const dryParsed = parseJsonOutput(dryStdout);
  const dryRows = Array.isArray(dryParsed)
    ? dryParsed
    : isObject(dryParsed) && Array.isArray(dryParsed.updates)
      ? dryParsed.updates
      : null;

  if (dryRows !== null) {
    for (const u of dryRows) {
      if (!isObject(u)) continue;
      const id = str(u.id) ?? str(u.name);
      const next = str(u.available ?? u.nextVersion ?? u.latest ?? u.version);
      if (!id || !next) continue;
      const scope = u.scope === "project" || u.scope === "user" ? u.scope : null;
      if (scope) {
        updatesById.set(`${id}\0${scope}`, next);
      } else {
        updatesById.set(id, next);
      }
    }
    return updatesById;
  }

  const cleaned = dryStdout.replace(ANSI_RE, "");
  for (const line of cleaned.split(/\r?\n/)) {
    const m = /^\[dry-run\]\s+Would upgrade\s+(\S+)\s+\((user|project)\):\s+(\S+)\s+->\s+(\S+)/.exec(
      line.trim(),
    );
    if (!m) continue;
    const pluginId = m[1]!;
    const scope = m[2]!;
    const toVersion = m[4]!;
    updatesById.set(`${pluginId}\0${scope}`, toVersion);
  }
  return updatesById;
}

export async function listInstalledPlugins(
  ctx: OmpCliContext,
  run?: OmpConfigRunner,
): Promise<OmpInstalledPlugin[]> {
  const runner = getRunner(ctx, READ_TIMEOUT_MS, run);
  const opts = { cwd: resolveCwd(ctx), env: ctx.env ?? process.env };

  const stdout = await runner(["plugin", "list", "--json"], opts);
  const parsed = parseJsonOutput(stdout);

  let updatesById = new Map<string, string>();
  try {
    const dryStdout = await runner(["plugin", "upgrade", "--dry-run"], opts);
    updatesById = parseUpgradeDryRunUpdates(dryStdout);
  } catch {
    // Best-effort: ignore upgrade dry-run failures.
  }

  const out: OmpInstalledPlugin[] = [];

  if (isObject(parsed) && (Array.isArray(parsed.marketplace) || Array.isArray(parsed.npm))) {
    const mpRows = Array.isArray(parsed.marketplace) ? parsed.marketplace : [];
    for (const mp of mpRows) {
      if (!isObject(mp)) continue;
      const id = str(mp.id);
      if (!id) continue;
      const { name, marketplace } = splitPluginId(id);
      const scope: "user" | "project" = mp.scope === "project" ? "project" : "user";
      const firstEntry =
        Array.isArray(mp.entries) && isObject(mp.entries[0]) ? mp.entries[0] : null;
      const enabled = firstEntry ? firstEntry.enabled !== false : mp.enabled !== false;
      const version = str(firstEntry?.version ?? mp.version);
      const updateAvailable =
        str(mp.updateAvailable ?? mp.update_available) ??
        updatesById.get(`${id}\0${scope}`) ??
        updatesById.get(id) ??
        null;
      out.push({
        id,
        name,
        marketplace,
        scope,
        enabled,
        version,
        updateAvailable,
      });
    }

    const npmRows = Array.isArray(parsed.npm) ? parsed.npm : [];
    for (const npmPkg of npmRows) {
      if (!isObject(npmPkg)) continue;
      const name = str(npmPkg.name);
      if (!name) continue;
      out.push({
        id: name,
        name,
        marketplace: "",
        scope: "user",
        enabled: npmPkg.enabled !== false,
        version: str(npmPkg.version),
        updateAvailable: updatesById.get(`${name}\0user`) ?? updatesById.get(name) ?? null,
      });
    }
    return out;
  }

  const rows = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.plugins)
      ? parsed.plugins
      : [];

  for (const row of rows) {
    if (!isObject(row)) continue;
    const name = str(row.name);
    const marketplace = str(row.marketplace) ?? "";
    const id = str(row.id) ?? (name && marketplace ? `${name}@${marketplace}` : name);
    if (!id || !name) continue;
    const scope: "user" | "project" = row.scope === "project" ? "project" : "user";
    out.push({
      id,
      name,
      marketplace,
      scope,
      enabled: row.enabled !== false,
      version: str(row.version),
      updateAvailable:
        str(row.updateAvailable ?? row.update_available) ??
        updatesById.get(`${id}\0${scope}`) ??
        updatesById.get(id) ??
        null,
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
    : isObject(parsed) && Array.isArray(parsed.hits)
      ? parsed.hits
      : isObject(parsed) && Array.isArray(parsed.skills)
        ? parsed.skills
        : isObject(parsed) && Array.isArray(parsed.items)
          ? parsed.items
          : [];

  const items: SkillshareSearchItem[] = [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const scope = str(row.scope);
    const name = str(row.name);
    const id = str(row.id) ?? (scope && name ? `@${scope}/${name}` : name);
    if (!id) continue;
    const author =
      str(row.author) ?? (isObject(row.publisher) ? str(row.publisher.username) : null);
    items.push({
      id,
      name: name ?? id,
      description: str(row.description) ?? "",
      downloads: numOrNull(row.weeklyDownloads ?? row.downloads ?? row.installs),
      author,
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
  const isUserScope =
    req.scope?.kind === "user" ||
    (!req.scope && !(req.projectCwd && req.projectCwd.trim().length > 0));
  if (isUserScope) {
    args.push("-g");
  }
  if ((req.action === "install" || req.action === "update") && req.allowScripts === true) {
    args.push("--yes");
  }

  const cwd =
    req.scope?.kind === "project"
      ? req.scope.projectCwd
      : resolveCwd({ ...ctx, projectCwd: req.projectCwd ?? ctx.projectCwd });

  try {
    const stdout = await runner(args, {
      cwd,
      env: ctx.env ?? process.env,
    });
    return { ok: true, output: stdout.replace(ANSI_RE, "").trim() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const requiresAllowScripts =
      /re-run with --yes|ships scripts:|--allow-scripts|contains scripts/i.test(message);
    if (requiresAllowScripts) {
      return { ok: false, output: message, requiresAllowScripts: true };
    }
    throw err;
  }
}
