// Shared presentation primitives for the Customizations Store (#1645).
import type {
  CustomizationScope,
  CustomizationsStatus,
  GitHubMcpServerItem,
  OmpPluginCatalogEntry,
  SkillsShItem,
} from "@omp-ui/core/customizations-types";
import { cn } from "../../lib/cn";
import { initials } from "../../lib/initials";
import { monogramColors } from "../../lib/project-colors";
import { Chip, StarIcon } from "../ui";

export interface InstalledCustomizationsIndex {
  mcpKeys: ReadonlySet<string>;
  pluginIds: ReadonlySet<string>;
  skillIds: ReadonlySet<string>;
  total: number;
}

export const EMPTY_INSTALLED_INDEX: InstalledCustomizationsIndex = {
  mcpKeys: new Set(),
  pluginIds: new Set(),
  skillIds: new Set(),
  total: 0,
};

/** Computes O(1) lookup sets and total count for items installed in `scope`. */
export function buildInstalledIndex(
  status: CustomizationsStatus | null,
  scope: CustomizationScope,
): InstalledCustomizationsIndex {
  if (!status) return EMPTY_INSTALLED_INDEX;
  const targetScope = scope.kind === "user" ? "user" : "project";
  const mcpKeys = new Set<string>();
  let mcpRowCount = 0;
  for (const srv of status.mcpServers.servers) {
    if (srv.scope === targetScope) {
      mcpKeys.add(srv.name);
      mcpRowCount += 1;
    }
  }
  const pluginIds = new Set<string>();
  for (const plugin of status.installedPlugins) {
    if (plugin.scope === targetScope) pluginIds.add(plugin.id);
  }
  const skillIds = new Set<string>();
  for (const skill of status.installedSkills) {
    if (skill.scope === targetScope) skillIds.add(skill.skillId);
  }
  return {
    mcpKeys,
    pluginIds,
    skillIds,
    total: mcpRowCount + pluginIds.size + skillIds.size,
  };
}

/** Single compact count formatter for stars, installs, and downloads. */
export function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** Short display label for a project path in scope selectors. */
export function shortProjectName(projectPath: string): string {
  const trimmed = projectPath.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? projectPath;
}

/** Derives a human-readable publisher/owner identifier for an MCP server. */
export function deriveMcpOwner(item: GitHubMcpServerItem): string {
  if (item.owner && item.owner.trim().length > 0) return item.owner.trim();
  if (item.repo) {
    const ghMatch = item.repo.match(/github\.com\/([^/\s#?]+)\/[^/\s#?]+/i);
    if (ghMatch?.[1]) return ghMatch[1].trim();
    const bareMatch = item.repo.match(/^([a-z0-9._-]+)\/[a-z0-9._-]+$/i);
    if (bareMatch?.[1]) return bareMatch[1].trim();
  }
  const firstSegment = item.id.split("/")[0]?.trim();
  return firstSegment && firstSegment.length > 0 ? firstSegment : item.serverKey;
}

/** Human-readable repo/owner subtitle for an MCP card or hero. */
export function formatMcpSubtitle(item: GitHubMcpServerItem): string {
  if (item.repo) {
    const ghMatch = item.repo.match(/github\.com\/([^/\s#?]+\/[^/\s#?]+)/i);
    if (ghMatch?.[1]) return ghMatch[1].replace(/\.git$/i, "");
    if (/^[a-z0-9._-]+\/[a-z0-9._-]+$/i.test(item.repo)) return item.repo;
  }
  return deriveMcpOwner(item);
}

/** Derives a stable seed for publisher monogram colour generation. */
export function deriveSkillOwner(item: SkillsShItem): string {
  const owner = item.source.split("/")[0]?.trim();
  return owner && owner.length > 0 ? owner : item.skillId;
}

/** Deterministic, CSP-safe WCAG-AA monogram tile backed by lib/project-colors. */
export function PublisherMonogram({
  label,
  seed,
  size = "md",
  className,
}: {
  label: string;
  seed?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const glyph = initials(label);
  const colors = monogramColors(seed ?? label);
  const sizeClass =
    size === "lg"
      ? "size-11 rounded-xl text-base"
      : size === "sm"
        ? "size-6.5 rounded-md text-[11px]"
        : "size-8.5 rounded-lg text-xs";

  return (
    <span
      aria-hidden
      style={colors}
      className={cn(
        "grid shrink-0 select-none place-items-center font-display font-semibold tracking-tight shadow-xs",
        sizeClass,
        className,
      )}
    >
      {glyph}
    </span>
  );
}

export interface WeeklyTrendSummary {
  firstWeek: number;
  latestWeek: number;
  /** Signed percentage change from week 1 to latest week, or null when week 1 is 0. */
  deltaPct: number | null;
}

/** Computes latest weekly installs and 8-week percentage change for a skill trend series. */
export function summarizeWeeklyTrend(values: readonly number[]): WeeklyTrendSummary | null {
  if (values.length < 2) return null;
  const firstWeek = values[0] ?? 0;
  const latestWeek = values[values.length - 1] ?? 0;
  const deltaPct = firstWeek > 0 ? Math.round(((latestWeek - firstWeek) / firstWeek) * 100) : null;
  return { firstWeek, latestWeek, deltaPct };
}

/** Min-max normalized 8-week sparkline with semantic rising/declining tone. */
export function SkillSparkline({
  values,
  width = 64,
  height = 18,
  showTooltip = false,
  className,
}: {
  values: readonly number[];
  width?: number;
  height?: number;
  showTooltip?: boolean;
  className?: string;
}) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const padY = 2;
  const plotH = Math.max(2, height - padY * 2);

  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const ratio = span === 0 ? 0.5 : (v - min) / span;
      const y = height - padY - ratio * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? 0;
  const risingOrFlat = last >= first;
  const summaryTitle = showTooltip
    ? `W1: ${formatCompactCount(first)} → W${values.length}: ${formatCompactCount(last)} (${values
        .map((v, i) => `W${i + 1}: ${formatCompactCount(v)}`)
        .join(", ")})`
    : undefined;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden={!showTooltip}
      role={showTooltip ? "img" : undefined}
      aria-label={summaryTitle}
      className={cn(
        "shrink-0",
        risingOrFlat ? "text-signal" : "text-ink-faint",
        className,
      )}
    >
      {summaryTitle && <title>{summaryTitle}</title>}
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

/** Neutral monospace star readout complying with ADR-0004. */
export function StarCount({ stars, className }: { stars: number; className?: string }) {
  if (stars <= 0) return null;
  return (
    <span
      title={`${stars.toLocaleString("en-US")} GitHub stars`}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums text-ink-mid",
        className,
      )}
    >
      <StarIcon filled className="size-3 text-ink-dim" />
      <span>{formatCompactCount(stars)}</span>
    </span>
  );
}

/** Editorial MCP server card shared by Discover, Search, and Drill-down. */
export function McpServerCard({
  item,
  installed,
  maxTransports = 2,
  onClick,
}: {
  item: GitHubMcpServerItem;
  installed: boolean;
  maxTransports?: number;
  onClick: () => void;
}) {
  const owner = deriveMcpOwner(item);
  const subtitle = formatMcpSubtitle(item);
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col justify-between gap-3 rounded-xl border border-line bg-raised p-3.5 text-left transition-colors hover:border-line-strong hover:bg-overlay"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-start gap-2.5">
          <PublisherMonogram label={item.title} seed={owner} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5">
              <span className="truncate text-sm font-medium text-ink">{item.title}</span>
              {installed && (
                <Chip tone="signal" className="shrink-0">
                  Installed
                </Chip>
              )}
            </div>
            <p className="truncate font-mono text-xs text-ink-faint">{subtitle}</p>
          </div>
        </div>
        <p className="line-clamp-2 text-xs leading-relaxed text-ink-dim">
          {item.description || "MCP server from the GitHub registry"}
        </p>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {item.transports.slice(0, maxTransports).map((t) => (
            <Chip key={t.id} tone="neutral">
              {t.badge}
            </Chip>
          ))}
          {item.language && item.transports.length < maxTransports && (
            <Chip tone="neutral">{item.language}</Chip>
          )}
        </div>
        <StarCount stars={item.stars} />
      </div>
    </button>
  );
}

/** Editorial Plugin card shared by Discover, Search, and Drill-down. */
export function PluginCard({
  item,
  installed,
  showCategory = false,
  onClick,
}: {
  item: OmpPluginCatalogEntry;
  installed: boolean;
  showCategory?: boolean;
  onClick: () => void;
}) {
  const authorLabel = item.author ?? item.marketplace;
  const isFirstParty = item.bundledKind !== null;
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col justify-between gap-3 rounded-xl border border-line bg-raised p-3.5 text-left transition-colors hover:border-line-strong hover:bg-overlay"
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-start gap-2.5">
          <PublisherMonogram
            label={item.displayName}
            seed={`${item.marketplace}:${item.author ?? item.name}`}
            size="md"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5">
              <span className="truncate text-sm font-medium text-ink">{item.displayName}</span>
              {installed ? (
                <Chip tone="signal" className="shrink-0">
                  Installed
                </Chip>
              ) : isFirstParty ? (
                <Chip tone="iris" className="shrink-0">
                  First-party
                </Chip>
              ) : null}
            </div>
            <p className="truncate font-mono text-xs text-ink-faint">{authorLabel}</p>
          </div>
        </div>
        <p className="line-clamp-2 text-xs leading-relaxed text-ink-dim">
          {item.description || item.marketplace}
        </p>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-line-soft pt-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {showCategory && item.category && <Chip tone="neutral">{item.category}</Chip>}
          {!showCategory && item.category && (
            <span className="truncate text-xs text-ink-faint">{item.category}</span>
          )}
          {item.hasLsp && <Chip tone="neutral">LSP</Chip>}
        </div>
        {item.version && (
          <span className="shrink-0 font-mono text-xs text-ink-faint">{item.version}</span>
        )}
      </div>
    </button>
  );
}

/** Ranked tabular Agent Skill row shared by Discover leaderboard, Search, and Drill-down. */
export function SkillLeaderboardRow({
  item,
  rank,
  installed,
  onClick,
}: {
  item: SkillsShItem;
  rank: number;
  installed: boolean;
  onClick: () => void;
}) {
  const owner = deriveSkillOwner(item);
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-overlay"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="w-5 shrink-0 text-right font-mono text-xs tabular-nums text-ink-faint">
          {rank}
        </span>
        <PublisherMonogram label={item.name} seed={owner} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-medium text-ink">{item.name}</span>
            {item.isOfficial && (
              <Chip tone="iris" className="shrink-0">
                Official
              </Chip>
            )}
          </div>
          <p className="truncate font-mono text-xs text-ink-faint">{item.source}</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <SkillSparkline values={item.weeklyInstalls} className="hidden sm:block" />
        <span
          title={`${item.installs.toLocaleString("en-US")} installs`}
          className="w-14 text-right font-mono text-xs tabular-nums text-ink-mid"
        >
          {formatCompactCount(item.installs)}
        </span>
        {installed ? (
          <Chip tone="signal">Installed</Chip>
        ) : (
          <Chip tone="neutral">Preview</Chip>
        )}
      </div>
    </button>
  );
}
