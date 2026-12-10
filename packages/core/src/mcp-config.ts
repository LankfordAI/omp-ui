import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getOmpAgentDir, readEffectiveDisabledExtensions } from "./omp-config";
import * as atomicWrite from "./atomic-write";
import { isValidMcpServerName } from "./mcp-preferences";
import type { McpRemoveServerRequest, McpUpsertServerRequest } from "./customizations-types";
import type {
  McpServerEntry,
  McpServerSource,
  McpServersResult,
  McpSetEnabledRequest,
} from "./types";

/**
 * Resolves the MCP servers omp would load for a project, and toggles them with
 * omp's own write algorithm. Two surfaces, one module:
 *
 * - {@link resolveMcpServers} walks the discovery providers omp consults
 *   (native `.omp/mcp.json` first, then translated tool configs — claude,
 *   gemini, opencode, cursor, windsurf, vscode — then the root `mcp.json`
 *   fallback) in omp's priority order. First definition by name wins; a
 *   same-named lower-priority entry still renders, marked `shadowedBy`, because
 *   a *disabled* winner still suppresses the loser (suppression, not dedup).
 *   omp's extension packages, claude marketplace plugins, and codex TOML are
 *   not read — servers sourced only there do not appear.
 *
 * - {@link setMcpServerEnabled} flips one server's enabled state. Global
 *   scope (`projectCwd: null`) is a port of omp's `setMcpServerEnabled`
 *   (src/mcp/config-writer.ts): writable sources (native, root mcp.json) get
 *   the `enabled` flag written back in place; tool-owned files are NEVER
 *   mutated — toggling those servers goes through the user-level
 *   `disabledServers`/`enabledServers` lists in the agent dir's `mcp.json`.
 *   Project scope deliberately diverges: its effective decision stays inside
 *   the project (an existing writable file or a secret-free suppression entry
 *   in `.omp/mcp.json`). The one unavoidable user-level change is releasing
 *   an allowlist pin that would otherwise override every project-local write.
 *
 * Redaction is a boundary rule, not a display choice: the DTO never carries
 * `env`, `headers`, `auth`, or `oauth` values, and http/sse endpoints are
 * stripped to origin + pathname. omp has no MCP RPC verbs, so this is a
 * config-effective view only: a live session picks a write up when it
 * re-reads its MCP config (omp's `/mcp reload`), otherwise on respawn.
 */

/** omp's own `$schema` default for mcp.json files (mcp/types.ts). */
const MCP_CONFIG_SCHEMA_URL =
  "https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/src/config/mcp-schema.json";

/** The loosest shape we honour in any provider file; unrelated keys survive writes. */
type RawServer = Record<string, unknown>;

interface McpConfigFile {
  $schema?: string;
  mcpServers?: Record<string, RawServer>;
  disabledServers?: string[];
  enabledServers?: string[];
  [key: string]: unknown;
}

/* ------------------------------------------------------------- resolution */

type Scope = "project" | "user";

interface ProviderFile {
  provider: McpServerSource;
  scope: Scope;
  path: string;
  /** Only native and root mcp.json files may be written back in place. */
  writable: boolean;
  /** Whether the file accepts JSONC comments and trailing commas (e.g. OpenCode). */
  jsonc?: boolean;
  /**
   * The name→config maps this file contributes, in priority order. Almost
   * every file has exactly one (`mcpServers`); `~/.claude.json` carries the
   * global map plus a per-project one, and opencode nests under `mcp.servers`
   * (or legacy flat `mcp`).
   */
  maps: (root: RawServer, projectCwd: string | null) => unknown[];
}

interface ProviderLocations {
  home: string;
  xdg: string;
  agentDir: string;
  projectCwd: string | null;
}

interface ProviderFileMetadata extends Omit<ProviderFile, "path"> {
  path: (locations: ProviderLocations) => string;
}

function asRecord(value: unknown): RawServer | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RawServer)
    : undefined;
}

/** `root.mcpServers` — the map shape every mcp.json-flavoured file shares. */
const mcpServersMap = (root: RawServer): unknown[] => [root.mcpServers];
const openCodeMap = (root: RawServer): unknown[] => {
  const mcp = asRecord(root.mcp);
  if (!mcp) return [];
  const servers = asRecord(mcp.servers);
  if (
    servers &&
    typeof servers.command !== "string" &&
    !Array.isArray(servers.command) &&
    typeof servers.url !== "string"
  ) {
    return [servers];
  }
  return [mcp];
};
const claudeUserMaps = (root: RawServer, cwd: string | null): unknown[] =>
  cwd === null
    ? [root.mcpServers]
    : [root.mcpServers, asRecord(asRecord(root.projects)?.[cwd])?.mcpServers];

/** Provider metadata in omp's enumeration order (first definition wins). */
const providerFiles: ProviderFileMetadata[] = [
  { provider: "native", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".omp", "mcp.json"), writable: true, maps: mcpServersMap },
  { provider: "native", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".omp", ".mcp.json"), writable: true, maps: mcpServersMap },
  { provider: "native", scope: "user", path: ({ agentDir }) => path.join(agentDir, "mcp.json"), writable: true, maps: mcpServersMap },
  { provider: "native", scope: "user", path: ({ agentDir }) => path.join(agentDir, ".mcp.json"), writable: true, maps: mcpServersMap },
  { provider: "claude", scope: "user", path: ({ home }) => path.join(home, ".claude", "mcp.json"), writable: false, maps: mcpServersMap },
  { provider: "claude", scope: "user", path: ({ home }) => path.join(home, ".claude.json"), writable: false, maps: claudeUserMaps },
  { provider: "claude", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".claude", "mcp.json"), writable: false, maps: mcpServersMap },
  { provider: "claude", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".claude", ".mcp.json"), writable: false, maps: mcpServersMap },
  { provider: "gemini", scope: "user", path: ({ home }) => path.join(home, ".gemini", "settings.json"), writable: false, maps: mcpServersMap },
  { provider: "gemini", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".gemini", "settings.json"), writable: false, maps: mcpServersMap },
  { provider: "opencode", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".opencode", "opencode.jsonc"), writable: false, jsonc: true, maps: openCodeMap },
  { provider: "opencode", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".opencode", "opencode.json"), writable: false, jsonc: true, maps: openCodeMap },
  { provider: "opencode", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, "opencode.jsonc"), writable: false, jsonc: true, maps: openCodeMap },
  { provider: "opencode", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, "opencode.json"), writable: false, jsonc: true, maps: openCodeMap },
  { provider: "opencode", scope: "user", path: ({ xdg }) => path.join(xdg, "opencode", "opencode.jsonc"), writable: false, jsonc: true, maps: openCodeMap },
  { provider: "opencode", scope: "user", path: ({ xdg }) => path.join(xdg, "opencode", "opencode.json"), writable: false, jsonc: true, maps: openCodeMap },
  { provider: "cursor", scope: "user", path: ({ home }) => path.join(home, ".cursor", "mcp.json"), writable: false, maps: mcpServersMap },
  { provider: "cursor", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".cursor", "mcp.json"), writable: false, maps: mcpServersMap },
  { provider: "windsurf", scope: "user", path: ({ home }) => path.join(home, ".codeium", "windsurf", "mcp_config.json"), writable: false, maps: mcpServersMap },
  { provider: "windsurf", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".windsurf", "mcp_config.json"), writable: false, maps: mcpServersMap },
  { provider: "vscode", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".vscode", "mcp.json"), writable: false, maps: mcpServersMap },
  { provider: "mcp-json", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, "mcp.json"), writable: true, maps: mcpServersMap },
  { provider: "mcp-json", scope: "project", path: ({ projectCwd }) => path.join(projectCwd!, ".mcp.json"), writable: true, maps: mcpServersMap },
];

function getProviderFiles(projectCwd: string | null, env: NodeJS.ProcessEnv): ProviderFile[] {
  const home = env.HOME ?? os.homedir();
  const locations: ProviderLocations = {
    home,
    xdg: env.XDG_CONFIG_HOME ?? path.join(home, ".config"),
    agentDir: getOmpAgentDir(env),
    projectCwd,
  };
  return providerFiles
    .filter((file) => projectCwd !== null || file.scope === "user")
    .map((file) => ({ ...file, path: file.path(locations) }));
}

interface ProviderSnapshot {
  file: ProviderFile;
  root: RawServer;
}

/**
 * Parses JSONC (line comments, block comments, trailing commas) without
 * disturbing string literals or silently accepting malformed tokens like `{,}`.
 */
function parseJsonc(raw: string): unknown {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  let out = "";
  let inString = false;
  let escaped = false;
  let prevSignificant = "";
  const len = text.length;

  const skipTrivia = (start: number): number => {
    let j = start;
    while (j < len) {
      const c = text[j]!;
      if (c === " " || c === "\t" || c === "\r" || c === "\n") {
        j++;
        continue;
      }
      if (c === "/" && text[j + 1] === "/") {
        j += 2;
        while (j < len && text[j] !== "\n") j++;
        continue;
      }
      if (c === "/" && text[j + 1] === "*") {
        const end = text.indexOf("*/", j + 2);
        if (end === -1) throw new SyntaxError("Unterminated block comment in JSONC");
        j = end + 2;
        continue;
      }
      break;
    }
    return j;
  };

  for (let i = 0; i < len; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (escaped) {
        escaped = false;
      } else if (c === "\\") {
        escaped = true;
      } else if (c === '"') {
        inString = false;
        prevSignificant = '"';
      }
      continue;
    }

    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < len && text[i] !== "\n") i++;
      if (i < len) out += "\n";
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) throw new SyntaxError("Unterminated block comment in JSONC");
      i = end + 1;
      continue;
    }
    if (c === ",") {
      const next = text[skipTrivia(i + 1)];
      if (
        (next === "}" || next === "]") &&
        prevSignificant !== "" &&
        prevSignificant !== "{" &&
        prevSignificant !== "[" &&
        prevSignificant !== ","
      ) {
        continue;
      }
    }
    out += c;
    if (c !== " " && c !== "\t" && c !== "\r" && c !== "\n") {
      prevSignificant = c;
    }
  }
  return JSON.parse(out);
}

/** One provider read/parse shared by resolution and definition lookup. */
async function loadProviderSnapshot(file: ProviderFile): Promise<ProviderSnapshot | undefined> {
  let text: string;
  try {
    text = await fs.promises.readFile(file.path, "utf8");
  } catch {
    return undefined;
  }
  const parsed = file.jsonc ? parseJsonc(text) : JSON.parse(text);
  return { file, root: asRecord(parsed) ?? {} };
}

/**
 * An http/sse endpoint safe to show: origin + pathname only. Userinfo, query
 * string, and hash all can carry tokens. An unparseable URL is cut at `?` and
 * stripped of any `user@` prefix rather than trusted.
 */
function redactUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    const noQuery = raw.split(/[?#]/, 1)[0] ?? "";
    return noQuery.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@]*@/, "$1");
  }
}

interface NormalizedServer {
  transport: McpServerEntry["transport"];
  endpoint: string;
  /** The raw `enabled` flag; undefined means the file said nothing (= on). */
  enabled: boolean | undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item) => typeof item === "string") ? (value as string[]) : undefined;
}

/** The transport identity of one raw entry, before redaction. */
interface TransportFacts {
  transport: McpServerEntry["transport"];
  command: string | undefined;
  args: string[] | undefined;
  url: string | undefined;
}

/**
 * Extracts one file's server entry down to its transport identity. opencode's
 * `mcp` map has its own shape (`type: "local"|"remote"`, `command`
 * string|array, `environment`); everything else is mcp.json-shaped.
 * Transport inference mirrors omp's `convertToLegacyConfig`:
 * `type` field, else `command` → stdio, `url` → http, else stdio.
 */
function extractTransport(provider: McpServerSource, raw: RawServer): TransportFacts {
  const type = typeof raw.type === "string" ? raw.type : undefined;
  let command: string | undefined;
  let args: string[] | undefined;
  let url: string | undefined;
  let transport: McpServerEntry["transport"] | undefined;

  if (provider === "opencode") {
    if (type === "local") transport = "stdio";
    else if (type === "remote") transport = "http";
    // opencode lets `command` be the whole argv; a separate `args` appends.
    const rawCommand = raw.command;
    if (Array.isArray(rawCommand)) {
      const argv = stringArray(rawCommand) ?? [];
      command = argv[0];
      const merged = [...argv.slice(1), ...(stringArray(raw.args) ?? [])];
      args = merged.length > 0 ? merged : undefined;
    } else {
      command = typeof rawCommand === "string" ? rawCommand : undefined;
      args = stringArray(raw.args);
    }
    url = typeof raw.url === "string" ? raw.url : undefined;
  } else {
    if (type === "stdio" || type === "http" || type === "sse") transport = type;
    command = typeof raw.command === "string" ? raw.command : undefined;
    args = stringArray(raw.args);
    url = typeof raw.url === "string" ? raw.url : undefined;
  }

  transport = transport ?? (command !== undefined ? "stdio" : url !== undefined ? "http" : "stdio");
  return { transport, command, args, url };
}

/**
 * Folds one file's server entry down to the three redacted facts the DTO
 * carries (see {@link extractTransport} for the shape handling).
 */
function normalizeServer(provider: McpServerSource, raw: RawServer): NormalizedServer {
  const { transport, command, args, url } = extractTransport(provider, raw);
  const endpoint =
    transport === "stdio"
      ? [command ?? "", ...(args ?? [])].join(" ").trim()
      : redactUrl(url ?? "");
  return { transport, endpoint, enabled: raw.enabled === false ? false : undefined };
}

/** `<agentDir>/mcp.json`'s denylist/allowlist; a parse failure degrades to empty. */
async function readServerLists(
  userPath: string,
  errors: McpServersResult["errors"],
): Promise<{ denylist: Set<string>; allowlist: Set<string> }> {
  const empty = { denylist: new Set<string>(), allowlist: new Set<string>() };
  let text: string;
  try {
    text = await fs.promises.readFile(userPath, "utf8");
  } catch {
    return empty; // absent or unreadable — no overrides, and not an error row
  }
  try {
    const root = asRecord(JSON.parse(text)) ?? {};
    const list = (key: string): Set<string> => {
      const value = root[key];
      return new Set(Array.isArray(value) ? value.filter((v) => typeof v === "string") : []);
    };
    return { denylist: list("disabledServers"), allowlist: list("enabledServers") };
  } catch (err) {
    errors.push({ path: userPath, message: err instanceof Error ? err.message : String(err) });
    return empty;
  }
}

/**
 * Every MCP server omp resolves for `projectCwd` — the working tree whose
 * project-scope config decides, which for a worktree session is its checkout
 * rather than the project root; `null` means global scope — user-scope
 * sources only, in provider-priority order.
 * The first occurrence of a name is the effective row; later same-name rows
 * follow immediately with `effective: false` and a `shadowedBy` pointer. One
 * malformed file lands in `errors` and never blocks the rest.
 * Allowlist-pinned rows carry `disableReach`: how far a project-scope disable
 * of that row would reach (issue #326).
 */
export async function resolveMcpServers(
  projectCwd: string | null,
  env: NodeJS.ProcessEnv = process.env,
  ompVersion: string | null = null,
): Promise<McpServersResult> {
  const errors: McpServersResult["errors"] = [];
  const servers: McpServerEntry[] = [];
  /** name → the effective row that claimed it. */
  const claimed = new Map<string, McpServerEntry>();

  const agentDir = getOmpAgentDir(env);
  const { denylist, allowlist } = await readServerLists(path.join(agentDir, "mcp.json"), errors);
  // `ompVersion` decides the layer semantics (union + `enabledExtensions` from
  // omp 19.4.11, replace before — issue #1688); null reads as pre-union.
  const disabledExtRes = readEffectiveDisabledExtensions(projectCwd, ompVersion, env);
  const disabledExtensions = new Set<string>();
  /** Ids a layer's `enabledExtensions` keeps on; also the pre-subtraction disable union. */
  const enabledExtensions = new Set<string>();
  const disabledUnion = new Set<string>();
  if (disabledExtRes.ok) {
    for (const item of disabledExtRes.disabled) {
      disabledExtensions.add(item);
    }
    for (const item of disabledExtRes.enabled) {
      enabledExtensions.add(item);
    }
    for (const item of disabledExtRes.disabledUnion) {
      disabledUnion.add(item);
    }
  } else {
    errors.push({ path: disabledExtRes.path, message: disabledExtRes.reason });
  }

  for (const file of getProviderFiles(projectCwd, env)) {
    let snapshot: ProviderSnapshot | undefined;
    try {
      snapshot = await loadProviderSnapshot(file);
    } catch (err) {
      errors.push({ path: file.path, message: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (snapshot === undefined) continue;
    for (const map of snapshot.file.maps(snapshot.root, projectCwd)) {
      const record = asRecord(map);
      if (!record) continue;
      for (const [name, raw] of Object.entries(record)) {
        const server = asRecord(raw);
        if (!server) continue;
        const { transport, endpoint, enabled } = normalizeServer(file.provider, server);
        const winner = claimed.get(name);
        if (winner) {
          servers.push({
            name,
            transport,
            endpoint,
            source: file.provider,
            scope: file.scope,
            sourcePath: file.path,
            effective: false,
            shadowedBy: `${winner.source}:${winner.sourcePath}`,
            state: enabled === false ? "disabled" : "enabled",
            disabledBy: enabled === false ? "config" : undefined,
            writable: file.writable,
          });
          continue;
        }
        const entry: McpServerEntry = {
          name,
          transport,
          endpoint,
          source: file.provider,
          scope: file.scope,
          sourcePath: file.path,
          effective: true,
          state: "enabled",
          writable: file.writable,
        };
        if (denylist.has(name)) {
          entry.state = "disabled";
          entry.disabledBy = "denylist";
        } else if (enabled === false && !allowlist.has(name)) {
          entry.state = "disabled";
          entry.disabledBy = "config";
        } else if (enabled === false) {
          // Reaching here means the allowlist is the only reason this row is
          // ON. omp honours that list at the user level only, so disabling
          // this server for one project has to clear the global pin (#324).
          entry.enabledBy = "allowlist";
        }
        if (entry.state !== "disabled" && disabledExtensions.has(`mcp:${entry.name}`)) {
          entry.state = "disabled";
          entry.disabledBy = "disabledExtensions";
        } else if (
          entry.state !== "disabled" &&
          disabledUnion.has(`mcp:${entry.name}`) &&
          enabledExtensions.has(`mcp:${entry.name}`)
        ) {
          // 19.4.11 `enabledExtensions` rescues this row from a config-layer
          // disable; the row stays ON, and the UI says why (#1688).
          entry.keptEnabledBy = "enabledExtensions";
        }
        claimed.set(name, entry);
        servers.push(entry);
      }
    }
  }
  // How far a project-scope disable of each pinned row reaches (#326). Pinned
  // rows are rare (zero to a couple), and the loop reads nothing when there
  // are none.
  for (const entry of servers) {
    if (!entry.effective || entry.enabledBy !== "allowlist") continue;
    const winner = await globalWinner(entry.name, env);
    entry.disableReach =
      winner === undefined || winner.raw.enabled !== false || winner.file.writable
        ? "project"
        : "global";
  }
  return { servers, errors };
}

/* ----------------------------------------------------------------- writer */

interface FileSnapshot {
  existed: boolean;
  text: string;
  config: McpConfigFile;
}

/**
 * A compensating write set for one toggle. Planning reads every original and
 * computes every final byte before commit begins. Commits are individually
 * atomic and sequential; a caught failure restores completed paths in reverse
 * order. This protects against ordinary reported I/O failures, not process or
 * machine crashes between commits — it is deliberately not crash consistency.
 */
class McpConfigWriteSet {
  private readonly snapshots = new Map<string, FileSnapshot>();
  private readonly writes = new Map<string, { text: string; mode?: number }>();
  private readonly configs = new Map<string, McpConfigFile>();
  async readConfig(filePath: string): Promise<McpConfigFile> {
    const planned = this.configs.get(filePath);
    if (planned !== undefined) return planned;

    let snapshot: FileSnapshot;
    try {
      const text = await fs.promises.readFile(filePath, "utf8");
      snapshot = { existed: true, text, config: JSON.parse(text) as McpConfigFile };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      snapshot = { existed: false, text: "", config: { mcpServers: {} } };
    }
    this.snapshots.set(filePath, snapshot);
    this.configs.set(filePath, snapshot.config);
    return snapshot.config;
  }

  async stageConfig(filePath: string, config: McpConfigFile, mode?: number): Promise<void> {
    if (!this.snapshots.has(filePath)) await this.readConfig(filePath);
    this.configs.set(filePath, config);
    this.writes.set(filePath, {
      text: JSON.stringify({ $schema: config.$schema ?? MCP_CONFIG_SCHEMA_URL, ...config }, null, 2),
      mode,
    });
  }

  commit(): void {
    const committed: string[] = [];
    try {
      for (const [filePath, { text, mode }] of this.writes) {
        atomicWrite.writeTextAtomic(filePath, text, mode);
        committed.push(filePath);
      }
    } catch (originalError) {
      const rollbackFailures: Array<{ path: string; error: unknown }> = [];
      for (const filePath of committed.reverse()) {
        const snapshot = this.snapshots.get(filePath)!;
        try {
          if (snapshot.existed) atomicWrite.writeTextAtomic(filePath, snapshot.text);
          else fs.rmSync(filePath, { force: true });
        } catch (error) {
          rollbackFailures.push({ path: filePath, error });
        }
      }
      if (rollbackFailures.length > 0) {
        const details = rollbackFailures
          .map(({ path: failedPath, error }) =>
            `${failedPath}: ${error instanceof Error ? error.message : String(error)}`,
          )
          .join("; ");
        throw new AggregateError(
          rollbackFailures.map(({ error }) => error),
          `Failed to roll back MCP config writes: ${details}`,
          { cause: originalError },
        );
      }
      throw originalError;
    }
  }
}

function readStringList(config: McpConfigFile, key: "disabledServers" | "enabledServers"): string[] {
  const value = config[key];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * Plans removal of one user-level allowlist name while preserving every other
 * list member and unrelated key.
 */
async function stageClearUserAllowlistEntry(
  writes: McpConfigWriteSet,
  userPath: string,
  name: string,
): Promise<void> {
  const config = await writes.readConfig(userPath);
  const allow = readStringList(config, "enabledServers").filter((entry) => entry !== name);
  const updated: McpConfigFile = { ...config };
  if (allow.length > 0) updated.enabledServers = allow.sort();
  else delete updated.enabledServers;
  await writes.stageConfig(userPath, updated);
}

/**
 * Flips one server's enabled state and resolves with the refreshed server
 * list so the renderer updates in one round trip. A write or parse failure
 * rejects; nothing is half-reported.
 *
 * Global scope (`projectCwd: null`) is a faithful port of omp's
 * `setMcpServerEnabled` (src/mcp/config-writer.ts). Project scope deliberately
 * diverges: the toggle writes only inside the project except when it must
 * release an allowlist pin; `req.sourcePath` is honoured in global scope only,
 * while the project writer resolves the winning definition itself.
 */
export async function setMcpServerEnabled(
  req: McpSetEnabledRequest,
  env: NodeJS.ProcessEnv = process.env,
  ompVersion: string | null = null,
): Promise<McpServersResult> {
  const writes = new McpConfigWriteSet();
  if (req.projectCwd === null) {
    await stageGlobalServerEnabled(writes, req.name, req.enabled, req.sourcePath, env);
  } else {
    await stageProjectServerEnabled(writes, req.projectCwd, req.name, req.enabled, env);
  }
  writes.commit();
  return resolveMcpServers(req.projectCwd, env, ompVersion);
}

/**
 * Global-scope toggle — omp's own write algorithm:
 *
 * - The first candidate file (writable `sourcePath`, then user mcp.json) that
 *   actually defines `name` gets `{ ...entry, enabled }` written back; the
 *   search stops there.
 * - Enable: clears any user denylist entry; adds a user allowlist entry only
 *   when no file was updated (a tool-owned source's `enabled: false` needs
 *   the override); drops the allowlist entry when a writable file now says
 *   `enabled: true` (redundant override).
 * - Disable: clears any user allowlist entry; adds a user denylist entry when
 *   no file was updated.
 *
 * The user mcp.json is read exactly once and written at most once per
 * toggle: the previous shape re-read it before every list operation, so one
 * toggle could interleave up to 5 reads and 3 partial rewrites with omp's own
 * writer. The lists are computed in memory from that single snapshot; the one
 * final write carries the list state and (when the user file was itself the
 * updated candidate) the entry flip together.
 */
async function stageGlobalServerEnabled(
  writes: McpConfigWriteSet,
  name: string,
  enabled: boolean,
  sourcePath: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const userPath = path.join(getOmpAgentDir(env), "mcp.json");
  // Read the user file once up front: it always supplies the deny/allow
  // lists, and it may be the winning candidate below.
  let userConfig = await writes.readConfig(userPath);
  const candidatePaths = [...new Set([sourcePath, userPath].filter((p) => p !== undefined))];
  let updatedInConfig = false;

  for (const filePath of candidatePaths) {
    const config = filePath === userPath ? userConfig : await writes.readConfig(filePath);
    const server = config.mcpServers?.[name];
    if (server === undefined) continue;
    const written: McpConfigFile = {
      ...config,
      mcpServers: { ...config.mcpServers, [name]: { ...server, enabled } },
    };
    await writes.stageConfig(filePath, written);
    if (filePath === userPath) userConfig = written;
    updatedInConfig = true;
    break;
  }

  const deny = new Set(readStringList(userConfig, "disabledServers"));
  const allow = new Set(readStringList(userConfig, "enabledServers"));
  if (enabled) {
    deny.delete(name);
    if (!updatedInConfig && !allow.has(name)) allow.add(name);
    else if (updatedInConfig && allow.has(name)) allow.delete(name);
  } else {
    allow.delete(name);
    if (!updatedInConfig) deny.add(name);
  }

  const denyList = [...deny].sort();
  const allowList = [...allow].sort();
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (
    !same(denyList, readStringList(userConfig, "disabledServers").sort()) ||
    !same(allowList, readStringList(userConfig, "enabledServers").sort())
  ) {
    const updated: McpConfigFile = { ...userConfig };
    if (denyList.length > 0) updated.disabledServers = denyList;
    else delete updated.disabledServers;
    if (allowList.length > 0) updated.enabledServers = allowList;
    else delete updated.enabledServers;
    await writes.stageConfig(userPath, updated);
  }
}

/** Every (file, raw) definition of `name`, in provider priority order. */
async function findDefinitions(
  name: string,
  files: ProviderFile[],
  projectCwd: string | null,
): Promise<Array<{ file: ProviderFile; raw: RawServer }>> {
  const defs: Array<{ file: ProviderFile; raw: RawServer }> = [];
  for (const file of files) {
    let snapshot: ProviderSnapshot | undefined;
    try {
      snapshot = await loadProviderSnapshot(file);
    } catch {
      continue; // the resolution pass already reports malformed files
    }
    if (snapshot === undefined) continue;
    for (const map of snapshot.file.maps(snapshot.root, projectCwd)) {
      const raw = asRecord(asRecord(map)?.[name]);
      if (raw) defs.push({ file: snapshot.file, raw });
    }
  }
  return defs;
}

/**
 * The definition every other project resolves for `name`, absent its own
 * project-scope override: the global-scope winner. Used to decide whether
 * dropping a user-level allowlist pin costs other projects the server
 * (issue #326).
 */
async function globalWinner(
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<{ file: ProviderFile; raw: RawServer } | undefined> {
  return (await findDefinitions(name, getProviderFiles(null, env), null))[0];
}

/**
 * The mcp.json schema is closed (`additionalProperties: false`), so skeleton
 * detection is structural: `enabled === false` and no keys beyond the
 * transport identity. Known accepted edge: a user-authored project entry
 * that is structurally identical to a skeleton and shadows a same-named
 * source gets deleted on enable — the effect ("server turns on using its
 * source definition") still matches the toggle's intent.
 */
const SKELETON_KEYS: Record<string, true> = { type: true, command: true, url: true, enabled: true };

function isDisableSkeleton(entry: RawServer): boolean {
  return entry.enabled === false && Object.keys(entry).every((key) => SKELETON_KEYS[key] === true);
}

/**
 * A secret-free suppression entry for the project override. It owns the name
 * (schema-valid, wins priority) and is suppressed by omp (never spawned), so
 * fidelity of args/env/headers is irrelevant — and none of them are copied:
 * `.omp/` may be committed to the repo, so `args`, `env`, `headers`, `auth`,
 * and `oauth` NEVER land here, and urls are redacted.
 */
function disableSkeleton(provider: McpServerSource, raw: RawServer): RawServer {
  const { transport, command, url } = extractTransport(provider, raw);
  if (transport === "stdio") {
    // A source with no command fails omp's validation and never runs anyway.
    return { command: command ?? "-", enabled: false };
  }
  return { type: transport, url: url === undefined ? "-" : redactUrl(url), enabled: false };
}

/**
 * Project-scope toggle — a deliberate divergence from omp's writer. The
 * invariant: a toggle decides THIS project and writes inside it (its
 * `.omp/mcp.json`, or a project-scope writable file that already defines the
 * server). It never writes a user-level *definition*, and never touches the
 * user denylist. The single exception is forced by omp's suppression rule
 * (see the disable bullet): clearing an `enabledServers` pin, because
 * nothing written inside a project can override it.
 *
 * A single priority walk mirrors resolution (which also avoids the latent
 * candidate-loop flaw of flipping a *shadowed* entry while a higher-priority
 * entry stays effective):
 *
 * - Winner in a project-scope writable file → flip `enabled` in place. On
 *   enable, a disable skeleton with a shadowed source behind it is DELETED
 *   instead — enabling a skeleton in place would run a broken argless copy,
 *   while deletion restores whatever the source says today (drift-safe).
 *   Skeleton removal keeps remaining `mcpServers` keys and every unrelated
 *   top-level key intact.
 * - Winner elsewhere, disabling → write a {@link disableSkeleton} into the
 *   project's `.omp/mcp.json` (a project entry with `enabled: false`
 *   suppresses the name for this project only; omp honours suppression, not
 *   drop).
 * - Disabling an allowlisted name → the pin is released in the same
 *   compensating write set. omp suppresses on
 *   `denylisted || (enabled === false && !allowlisted)` and reads both lists
 *   from the user file only, so the project write alone is a silent no-op
 *   (#324); omp's own `/mcp disable` clears the pin for the same reason.
 *   Clearing it alone would also drop the server in every other project whose
 *   global winner says `enabled: false`, so when that winner is a file omp-ui
 *   may write, it is flipped to `enabled: true` and the pin becomes redundant
 *   instead of load-bearing (#326). A tool-owned winner has no such lever —
 *   omp-ui never mutates another tool's config, and omp offers no
 *   project-scoped allowlist — so that case stays global and the UI warns
 *   (`disableReach: "global"`).
 * - Winner elsewhere, enabling → nothing project-local can beat the user
 *   denylist or a source's `enabled: false` without copying secrets into a
 *   possibly-committed project file, so those states reject with a pointer
 *   to the global manager; an already-enabled server is an idempotent no-op.
 */
async function stageProjectServerEnabled(
  writes: McpConfigWriteSet,
  /** The working tree whose project-scope config decides — a worktree
   *  session's checkout, not the project root it is registered under. */
  projectCwd: string,
  name: string,
  enabled: boolean,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const defs = await findDefinitions(name, getProviderFiles(projectCwd, env), projectCwd);
  const winner = defs[0];
  if (winner === undefined) {
    throw new Error(`Server "${name}" is not defined in any config source.`);
  }

  // Both directions consult the user lists; read them once. omp reads them
  // from this file alone, which is also the only place a pin can be cleared.
  const userPath = path.join(getOmpAgentDir(env), "mcp.json");
  const errors: McpServersResult["errors"] = [];
  const { denylist, allowlist } = await readServerLists(userPath, errors);

  // Stage the project-local decision first. Apart from making the write set
  // read naturally, this means a caught later failure can remove a newly
  // created override rather than leaving an inert file behind.
  if (winner.file.scope === "project" && winner.file.writable) {
    const config = await writes.readConfig(winner.file.path);
    if (enabled && isDisableSkeleton(winner.raw) && defs.length > 1) {
      const { [name]: _removed, ...rest } = config.mcpServers ?? {};
      await writes.stageConfig(winner.file.path, { ...config, mcpServers: rest });
    } else {
      await writes.stageConfig(winner.file.path, {
        ...config,
        mcpServers: { ...config.mcpServers, [name]: { ...winner.raw, enabled } },
      });
    }
  } else if (!enabled) {
    const overridePath = path.join(projectCwd, ".omp", "mcp.json");
    const config = await writes.readConfig(overridePath);
    await writes.stageConfig(overridePath, {
      ...config,
      mcpServers: {
        ...config.mcpServers,
        [name]: disableSkeleton(winner.file.provider, winner.raw),
      },
    });
  } else {
    // Enabling a server defined outside the project: mirror resolution's state
    // derivation to reject the states no project-local write can change.
    if (denylist.has(name)) {
      throw new Error(
        `"${name}" is disabled by the user-level denylist — enable it globally from Settings → MCP servers.`,
      );
    }
    if (winner.raw.enabled === false && !allowlist.has(name)) {
      throw new Error(
        `"${name}" is disabled in its source config — enable it globally from Settings → MCP servers.`,
      );
    }
    // Already effectively enabled — idempotent no-op, no write.
  }

  // The pin outranks anything a project file can say. Releasing a load-bearing
  // pin also turns on a writable global winner so other projects stay served.
  if (!enabled && allowlist.has(name)) {
    const global = await globalWinner(name, env);
    if (global !== undefined && global.raw.enabled === false && global.file.writable) {
      const config = await writes.readConfig(global.file.path);
      await writes.stageConfig(global.file.path, {
        ...config,
        mcpServers: { ...config.mcpServers, [name]: { ...global.raw, enabled: true } },
      });
    }
    await stageClearUserAllowlistEntry(writes, userPath, name);
  }
}

/* ------------------------------------------------------ store upsert/remove */

function validateHttpUrl(raw: string | undefined): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0) {
    throw new Error("MCP http/sse server requires a non-empty url");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid MCP server URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`MCP server URL must use http: or https: (got ${parsed.protocol})`);
  }
  return trimmed;
}

function cleanStringRecord(record: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!record) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k.trim().length === 0 || typeof v !== "string") continue;
    out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Inserts or updates an MCP server entry in the native writable `mcp.json` for
 * the requested scope (`<ompAgentDir>/mcp.json` or `<projectCwd>/.omp/mcp.json`).
 */
export async function upsertMcpServer(
  req: McpUpsertServerRequest,
  env: NodeJS.ProcessEnv = process.env,
  ompVersion: string | null = null,
): Promise<McpServersResult> {
  if (!isValidMcpServerName(req.name)) {
    throw new Error(`Invalid MCP server name: ${req.name}`);
  }

  const entry: RawServer = { type: req.transport };
  let hasSecrets = false;
  if (req.transport === "stdio") {
    const command = typeof req.command === "string" ? req.command.trim() : "";
    if (command.length === 0) {
      throw new Error("MCP stdio server requires a non-empty command");
    }
    entry.command = command;
    if (Array.isArray(req.args) && req.args.length > 0) {
      entry.args = req.args.map((a) => String(a));
    }
    const envMap = cleanStringRecord(req.env);
    if (envMap) {
      entry.env = envMap;
      hasSecrets = true;
    }
  } else {
    entry.url = validateHttpUrl(req.url);
    const headers = cleanStringRecord(req.headers);
    if (headers) {
      entry.headers = headers;
      hasSecrets = true;
    }
  }

  const targetPath =
    req.scope.kind === "user"
      ? path.join(getOmpAgentDir(env), "mcp.json")
      : path.join(req.scope.projectCwd, ".omp", "mcp.json");

  const writes = new McpConfigWriteSet();
  const config = await writes.readConfig(targetPath);
  const existingServers = asRecord(config.mcpServers) ?? {};
  if (Object.hasOwn(existingServers, req.name) && req.overwrite !== true) {
    throw new Error(`MCP server "${req.name}" already exists in ${targetPath}`);
  }

  const updated: McpConfigFile = {
    ...config,
    mcpServers: {
      ...(config.mcpServers ?? {}),
      [req.name]: entry,
    },
  };
  if (Array.isArray(config.disabledServers)) {
    const filtered = readStringList(config, "disabledServers").filter((n) => n !== req.name);
    if (filtered.length > 0) updated.disabledServers = filtered;
    else delete updated.disabledServers;
  }

  const mode = hasSecrets && process.platform !== "win32" ? 0o600 : undefined;
  await writes.stageConfig(targetPath, updated, mode);
  writes.commit();
  return resolveMcpServers(req.projectCwd, env, ompVersion);
}

/**
 * Removes an MCP server entry from the native writable `mcp.json` for the
 * requested scope (never mutates external `.claude`/`.cursor`/`.vscode` files).
 */
export async function removeMcpServer(
  req: McpRemoveServerRequest,
  env: NodeJS.ProcessEnv = process.env,
  ompVersion: string | null = null,
): Promise<McpServersResult> {
  if (!isValidMcpServerName(req.name)) {
    throw new Error(`Invalid MCP server name: ${req.name}`);
  }

  const targetPath =
    req.scope.kind === "user"
      ? path.join(getOmpAgentDir(env), "mcp.json")
      : path.join(req.scope.projectCwd, ".omp", "mcp.json");

  if (!fs.existsSync(targetPath)) {
    return resolveMcpServers(req.projectCwd, env, ompVersion);
  }

  const writes = new McpConfigWriteSet();
  const config = await writes.readConfig(targetPath);
  const existingServers: Record<string, RawServer> = { ...(config.mcpServers ?? {}) };
  delete existingServers[req.name];

  const updated: McpConfigFile = {
    ...config,
    mcpServers: existingServers,
  };
  if (req.scope.kind === "user") {
    const disabled = readStringList(config, "disabledServers").filter((n) => n !== req.name);
    if (disabled.length > 0) updated.disabledServers = disabled;
    else delete updated.disabledServers;

    const enabled = readStringList(config, "enabledServers").filter((n) => n !== req.name);
    if (enabled.length > 0) updated.enabledServers = enabled;
    else delete updated.enabledServers;
  }

  await writes.stageConfig(targetPath, updated);
  writes.commit();
  return resolveMcpServers(req.projectCwd, env, ompVersion);
}
