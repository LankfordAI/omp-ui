// Customizations Store (#1641): pure types, DTOs, and helpers shared between
// @omp-ui/core, desktop main, and renderer. Zero Node or Electron imports.
import { isValidMcpServerName } from "./mcp-preferences";
import type { McpServersResult } from "./types";

export type CustomizationScope =
  | { kind: "user" }
  | { kind: "project"; projectCwd: string };

export interface CustomizationsSourcePrefs {
  githubMcp: boolean;
  skillsSh: boolean;
  skillshare: boolean;
}

export const DEFAULT_CUSTOMIZATIONS_SOURCES: Readonly<CustomizationsSourcePrefs> = {
  githubMcp: true,
  skillsSh: true,
  skillshare: true,
} as const;

export const OFFICIAL_ANTHROPIC_MARKETPLACE_REPO = "anthropics/claude-plugins-official";
export const OFFICIAL_ANTHROPIC_MARKETPLACE_NAME = "claude-plugins-official";

export interface McpFieldSchema {
  kind: "header" | "env";
  name: string;
  description: string | null;
  isSecret: boolean;
  required: boolean;
}

export interface GitHubMcpTransportOption {
  id: string;
  label: string;
  badge: string;
  transport: "http" | "sse" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  requiresDocker?: boolean;
  oauthLikely?: boolean;
  fields: McpFieldSchema[];
}

export interface GitHubMcpServerItem {
  id: string;
  serverKey: string;
  title: string;
  description: string;
  version: string | null;
  repo: string | null;
  homepage: string | null;
  stars: number;
  isOrg: boolean;
  license: string | null;
  owner?: string | null;
  language?: string | null;
  transports: GitHubMcpTransportOption[];
  unsupportedPackageNote: string | null;
}

export interface GitHubMcpPage {
  servers: GitHubMcpServerItem[];
  nextCursor: string | null;
  total: number | null;
}

export type SkillsShFeed = "all-time" | "trending";

export interface SkillsShItem {
  id: string;
  source: string;
  skillId: string;
  name: string;
  installs: number;
  weeklyInstalls: number[];
  isOfficial: boolean;
  installableViaGithub: boolean;
}

export interface SkillsShPage {
  feed: "all-time" | "trending" | "search";
  page: number;
  hasMore: boolean;
  skills: SkillsShItem[];
}

export interface SkillsShInstallPreviewFile {
  relPath: string;
  size: number;
  isScript: boolean;
  /** 40-hex Git blob SHA-1 from the resolved tree; verified on file read. */
  sha: string;
}

export interface SkillsShFrontmatter {
  name: string;
  description: string;
  license: string | null;
  version: string | null;
  author: string | null;
  compatibility: string | null;
  /** Normalized list from `allowed-tools` (space/comma-delimited string or YAML array). */
  allowedTools: string[];
}

export interface SkillsShInstallPreview {
  repo: string;
  skillId: string;
  commit: string;
  rootPath: string;
  files: SkillsShInstallPreviewFile[];
  totalBytes: number;
  hasScripts: boolean;
  alreadyExists: boolean;
  ownedByOmpUi: boolean;
  /** Present when `ownedByOmpUi` is true (from local `.omp-ui-origin.json`). */
  installedOrigin: InstalledLocalSkillOrigin | null;
  /** Parsed SKILL.md frontmatter; null only if SKILL.md fetch/decode failed non-fatally. */
  frontmatter: SkillsShFrontmatter | null;
  /** SKILL.md body with YAML frontmatter stripped (capped at 64 KiB for display). */
  skillMarkdown: string | null;
  /** True when `skillMarkdown` was truncated to the preview display cap. */
  skillMarkdownTruncated: boolean;
  /** Non-fatal notice when SKILL.md could not be fetched for preview. */
  skillMarkdownError: string | null;
}

export interface CustomizationsReadSkillsShFileRequest {
  repo: string;
  commit: string;
  rootPath: string;
  relPath: string;
  expectedSha: string;
}

export interface SkillsShFileContent {
  relPath: string;
  size: number;
  isBinary: boolean;
  truncated: boolean;
  /** UTF-8 text when `!isBinary`, otherwise null. */
  text: string | null;
}

export interface OmpMarketplaceSummary {
  name: string;
  source: string;
  pluginCount: number | null;
}

export interface OmpPluginCatalogEntry {
  id: string;
  name: string;
  displayName: string;
  marketplace: string;
  description: string;
  category: string | null;
  author: string | null;
  version: string | null;
  homepage: string | null;
  bundledKind: "plugins" | "external_plugins" | null;
  hasLsp: boolean;
  tags: string[];
}

export interface OmpInstalledPlugin {
  id: string;
  name: string;
  marketplace: string;
  scope: "user" | "project";
  enabled: boolean;
  version: string | null;
  updateAvailable: string | null;
}

export interface InstalledLocalSkillOrigin {
  source: "skills.sh";
  repo: string;
  skillId: string;
  commit: string;
  installedAt: string;
}

export interface InstalledLocalSkill {
  skillId: string;
  name: string;
  description: string;
  scope: "user" | "project";
  dirPath: string;
  origin: InstalledLocalSkillOrigin | null;
}

export interface SkillshareSearchItem {
  id: string;
  name: string;
  description: string;
  downloads: number | null;
  author: string | null;
  version: string | null;
  homepage: string | null;
}

export interface SkillshareSearchResult {
  query: string;
  items: SkillshareSearchItem[];
  error?: string | null;
}

export interface CustomizationsStatus {
  ompAvailable: boolean;
  ompVersion: string | null;
  sources: CustomizationsSourcePrefs;
  marketplaces: OmpMarketplaceSummary[];
  officialMarketplaceConnected: boolean;
  installedPlugins: OmpInstalledPlugin[];
  installedSkills: InstalledLocalSkill[];
  mcpServers: McpServersResult;
  errors: string[];
}

/* ----------------------------------------------------------- IPC DTOs */

export interface McpUpsertServerRequest {
  projectCwd: string | null;
  scope: CustomizationScope;
  name: string;
  transport: "http" | "sse" | "stdio";
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  overwrite?: boolean;
}

export interface McpRemoveServerRequest {
  projectCwd: string | null;
  scope: CustomizationScope;
  name: string;
}

export interface CustomizationsBrowseGithubMcpRequest {
  cursor?: string | null;
  search?: string | null;
  limit?: number | null;
  refresh?: boolean;
}

export interface CustomizationsBrowseSkillsShRequest {
  feed?: SkillsShFeed;
  page?: number;
  search?: string | null;
  limit?: number | null;
  refresh?: boolean;
}

export interface CustomizationsPreviewSkillsShRequest {
  repo: string;
  skillId: string;
  scope: CustomizationScope;
}

export interface CustomizationsBrowseSkillshareRequest {
  query: string;
  projectCwd?: string | null;
}

export interface CustomizationsDiscoverPluginsRequest {
  marketplace?: string | null;
  query?: string | null;
  projectCwd?: string | null;
  refresh?: boolean;
}

export interface CustomizationsManageMarketplaceRequest {
  action: "add" | "remove" | "update";
  target?: string | null;
  projectCwd?: string | null;
}

export type OmpPluginActionKind =
  | "install"
  | "uninstall"
  | "enable"
  | "disable"
  | "upgrade";

export interface CustomizationsPluginActionRequest {
  action: OmpPluginActionKind;
  pluginId: string;
  scope?: CustomizationScope;
  dryRun?: boolean;
  force?: boolean;
  projectCwd?: string | null;
}

export interface CustomizationsPluginActionResult {
  ok: boolean;
  output: string;
  dryRun: boolean;
  needsRestart?: boolean;
}

export interface CustomizationsInstallSkillsShRequest {
  repo: string;
  skillId: string;
  commit: string;
  scope: CustomizationScope;
  overwrite?: boolean;
}

export interface CustomizationsRemoveLocalSkillRequest {
  skillId: string;
  scope: CustomizationScope;
}

export type SkillshareActionKind = "install" | "uninstall" | "update";

export interface CustomizationsSkillshareActionRequest {
  action: SkillshareActionKind;
  spec: string;
  allowScripts?: boolean;
  scope?: CustomizationScope;
  projectCwd?: string | null;
}

export interface CustomizationsSkillshareActionResult {
  ok: boolean;
  output: string;
  requiresAllowScripts?: boolean;
}

/* ----------------------------------------------------------- Pure helpers */

const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Validates a skill directory slug (1–64 chars, no path traversal). */
export function isValidSkillSlug(slug: string): boolean {
  if (typeof slug !== "string" || slug.length === 0 || slug.length > 64) return false;
  if (slug.includes("..")) return false;
  return SKILL_SLUG_RE.test(slug);
}

/**
 * Derives a default MCP server key from a registry name such as
 * `io.github.upstash/context7` → `context7`, falling back to `"mcp-server"`.
 */
export function deriveDefaultServerKey(serverName: string): string {
  const trimmed = serverName.trim();
  const segments = trimmed.split("/").filter((s) => s.length > 0);
  const last = segments.length > 0 ? segments[segments.length - 1]! : trimmed;
  const cleaned = last
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);
  if (cleaned.length > 0 && isValidMcpServerName(cleaned)) {
    return cleaned;
  }
  return "mcp-server";
}

export interface PluginCategoryGroup {
  category: string;
  entries: OmpPluginCatalogEntry[];
}

/**
 * Groups plugins by category, merging `null` and categories with fewer than
 * `smallThreshold` entries into `"other"`. Sorted by count descending with
 * `"other"` always last.
 */
export function groupPluginsByCategory(
  entries: readonly OmpPluginCatalogEntry[],
  smallThreshold = 4,
): PluginCategoryGroup[] {
  const raw = new Map<string, OmpPluginCatalogEntry[]>();
  for (const entry of entries) {
    const key = entry.category && entry.category.trim().length > 0
      ? entry.category.trim().toLowerCase()
      : "other";
    let list = raw.get(key);
    if (!list) {
      list = [];
      raw.set(key, list);
    }
    list.push(entry);
  }

  const other: OmpPluginCatalogEntry[] = [];
  const kept: PluginCategoryGroup[] = [];
  for (const [category, list] of raw) {
    if (category === "other" || list.length < smallThreshold) {
      other.push(...list);
    } else {
      kept.push({ category, entries: list });
    }
  }

  kept.sort((a, b) => b.entries.length - a.entries.length || a.category.localeCompare(b.category));
  if (other.length > 0) {
    kept.push({ category: "other", entries: other });
  }
  return kept;
}

const REDACTED_MASK = "••••••••";

/**
 * Builds a JSON preview of the MCP server entry that will be written to
 * `mcp.json`, masking any non-empty secret header/env values.
 */
export function buildRedactedMcpPreview(
  serverKey: string,
  transport: GitHubMcpTransportOption,
  values: Readonly<Record<string, string>>,
): string {
  const secretNames = new Set(
    transport.fields.filter((f) => f.isSecret).map((f) => `${f.kind}:${f.name}`),
  );
  const entry: Record<string, unknown> = { type: transport.transport };

  if (transport.transport === "http" || transport.transport === "sse") {
    if (transport.url) entry.url = transport.url;
    const headers: Record<string, string> = {};
    for (const field of transport.fields) {
      if (field.kind !== "header") continue;
      const val = values[field.name] ?? "";
      if (val.length === 0) continue;
      headers[field.name] = secretNames.has(`header:${field.name}`) ? REDACTED_MASK : val;
    }
    if (Object.keys(headers).length > 0) entry.headers = headers;
  } else {
    if (transport.command) entry.command = transport.command;
    if (transport.args && transport.args.length > 0) entry.args = [...transport.args];
    const env: Record<string, string> = {};
    for (const field of transport.fields) {
      if (field.kind !== "env") continue;
      const val = values[field.name] ?? "";
      if (val.length === 0) continue;
      env[field.name] = secretNames.has(`env:${field.name}`) ? REDACTED_MASK : val;
    }
    if (Object.keys(env).length > 0) entry.env = env;
  }

  return JSON.stringify({ mcpServers: { [serverKey]: entry } }, null, 2);
}
