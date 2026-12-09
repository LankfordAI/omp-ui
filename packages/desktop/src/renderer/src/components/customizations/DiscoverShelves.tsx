// Editorial Discover shelves & global search results for Customizations Store (#1645).
import { useMemo } from "react";
import {
  groupPluginsByCategory,
  type CustomizationsSourcePrefs,
  type GitHubMcpServerItem,
  type OmpPluginCatalogEntry,
  type SkillshareSearchItem,
  type SkillsShItem,
} from "@omp-ui/core/customizations-types";
import { fuzzyBest } from "../../lib/fuzzy";
import type { CustomizationsSection } from "../../store";
import { Button, Empty, Panel } from "../ui";
import {
  formatCompactCount,
  McpServerCard,
  PluginCard,
  PublisherMonogram,
  SkillLeaderboardRow,
  type InstalledCustomizationsIndex,
} from "./shared";
import {
  selectSpotlightItems,
  SpotlightHero,
  type SpotlightSelection,
} from "./SpotlightHero";

export type SelectedCustomization =
  | SpotlightSelection
  | { kind: "skillshare"; item: SkillshareSearchItem };

function ShelfHeader({
  title,
  subtitle,
  count,
  onSeeAll,
}: {
  title: string;
  subtitle?: string;
  count: number;
  onSeeAll?: () => void;
}) {
  return (
    <div className="mb-2.5 flex items-baseline justify-between gap-2">
      <div className="flex min-w-0 items-baseline gap-2">
        <h3 className="font-display text-sm font-semibold tracking-tight text-ink">{title}</h3>
        {subtitle && <span className="truncate text-xs text-ink-faint">{subtitle}</span>}
      </div>
      {onSeeAll && (
        <Button variant="ghost" size="xs" onClick={onSeeAll}>
          {`See all (${count})`}
        </Button>
      )}
    </div>
  );
}

function FeedErrorCard({
  label,
  error,
  onRetry,
}: {
  label: string;
  error: string;
  onRetry: () => void;
}) {
  return (
    <Panel className="flex items-center justify-between gap-3 border-rose/40 p-3">
      <div className="min-w-0">
        <p className="text-xs font-medium text-ink">{label}</p>
        <p className="truncate text-xs text-rose">{error}</p>
      </div>
      <Button size="xs" onClick={onRetry}>
        Retry
      </Button>
    </Panel>
  );
}

export function DiscoverShelves({
  sources,
  installed,
  officialMarketplaceConnected,
  connectingOfficial,
  connectOfficialError,
  onConnectOfficial,
  onOpenSources,
  searchQuery,
  mcpServers,
  mcpLoading,
  mcpError,
  onRetryMcp,
  plugins,
  pluginsLoading,
  pluginsError,
  onRetryPlugins,
  skills,
  skillsLoading,
  skillsError,
  onRetrySkills,
  searchMcpServers,
  searchSkills,
  searchSkillshare,
  searchLoading,
  onSelect,
  onOpenSection,
}: {
  sources: CustomizationsSourcePrefs;
  installed: InstalledCustomizationsIndex;
  officialMarketplaceConnected: boolean;
  connectingOfficial: boolean;
  connectOfficialError: string | null;
  onConnectOfficial: () => void;
  onOpenSources: () => void;
  searchQuery: string;
  mcpServers: readonly GitHubMcpServerItem[];
  mcpLoading: boolean;
  mcpError: string | null;
  onRetryMcp: () => void;
  plugins: readonly OmpPluginCatalogEntry[];
  pluginsLoading: boolean;
  pluginsError: string | null;
  onRetryPlugins: () => void;
  skills: readonly SkillsShItem[];
  skillsLoading: boolean;
  skillsError: string | null;
  onRetrySkills: () => void;
  searchMcpServers: readonly GitHubMcpServerItem[];
  searchSkills: readonly SkillsShItem[];
  searchSkillshare: readonly SkillshareSearchItem[];
  searchLoading: boolean;
  onSelect: (sel: SelectedCustomization) => void;
  onOpenSection: (section: CustomizationsSection) => void;
}) {
  const categoryGroups = useMemo(() => groupPluginsByCategory(plugins), [plugins]);
  const trimmedQuery = searchQuery.trim();

  const spotlight = useMemo(
    () =>
      selectSpotlightItems({
        mcpServers: sources.githubMcp ? mcpServers : [],
        plugins,
        skills: sources.skillsSh ? skills : [],
      }),
    [sources.githubMcp, sources.skillsSh, mcpServers, plugins, skills],
  );

  // Exclude hero MCP servers from the first shelf when the catalog has > 6 items,
  // preventing Spotlight/shelf duplication while preserving small catalogs.
  const shelfMcpServers = useMemo(() => {
    if (mcpServers.length <= 6) return mcpServers.slice(0, 6);
    const filtered = mcpServers.filter((srv) => !spotlight.excludedMcpIds.has(srv.id));
    return (filtered.length > 0 ? filtered : mcpServers).slice(0, 6);
  }, [mcpServers, spotlight.excludedMcpIds]);

  const matchingPlugins = useMemo(() => {
    if (!trimmedQuery) return [];
    const scored: { item: OmpPluginCatalogEntry; score: number }[] = [];
    for (const item of plugins) {
      const hit = fuzzyBest(trimmedQuery, [
        { text: item.displayName, weight: 1 },
        { text: item.name, weight: 0.9 },
        { text: item.description, weight: 0.5, report: false },
        { text: item.tags.join(" "), weight: 0.4, report: false },
      ]);
      if (hit !== null) scored.push({ item, score: hit.score });
    }
    return scored.sort((a, b) => b.score - a.score).map((s) => s.item);
  }, [plugins, trimmedQuery]);

  if (trimmedQuery.length > 0) {
    const totalResults =
      searchMcpServers.length +
      matchingPlugins.length +
      searchSkills.length +
      searchSkillshare.length;

    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-semibold tracking-tight text-ink">
            {searchLoading
              ? `Searching for "${trimmedQuery}"…`
              : `${totalResults} result${totalResults === 1 ? "" : "s"} for "${trimmedQuery}"`}
          </h2>
        </div>

        {!searchLoading && totalResults === 0 && (
          <Empty
            title="No matching customizations"
            hint="Try a shorter keyword or enable additional feeds in Sources."
            action={
              <Button size="xs" onClick={onOpenSources}>
                Open sources
              </Button>
            }
          />
        )}

        {sources.githubMcp && searchMcpServers.length > 0 && (
          <section>
            <ShelfHeader title="GitHub MCP servers" count={searchMcpServers.length} />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {searchMcpServers.map((item) => (
                <McpServerCard
                  key={item.id}
                  item={item}
                  installed={installed.mcpKeys.has(item.serverKey)}
                  onClick={() => onSelect({ kind: "mcp", item })}
                />
              ))}
            </div>
          </section>
        )}

        {matchingPlugins.length > 0 && (
          <section>
            <ShelfHeader title="Plugins" count={matchingPlugins.length} />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {matchingPlugins.map((item) => (
                <PluginCard
                  key={item.id}
                  item={item}
                  installed={installed.pluginIds.has(item.id)}
                  showCategory
                  onClick={() => onSelect({ kind: "plugin", item })}
                />
              ))}
            </div>
          </section>
        )}

        {sources.skillsSh && searchSkills.length > 0 && (
          <section>
            <ShelfHeader title="Agent skills" count={searchSkills.length} />
            <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
              {searchSkills.map((item, idx) => (
                <SkillLeaderboardRow
                  key={item.id}
                  item={item}
                  rank={idx + 1}
                  installed={installed.skillIds.has(item.skillId)}
                  onClick={() => onSelect({ kind: "skill", item })}
                />
              ))}
            </div>
          </section>
        )}

        {sources.skillshare && searchSkillshare.length > 0 && (
          <section>
            <ShelfHeader title="Skillshare registry" count={searchSkillshare.length} />
            <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
              {searchSkillshare.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "skillshare", item })}
                  className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-overlay"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <PublisherMonogram
                      label={item.name}
                      seed={item.author ?? item.id}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink">{item.name}</p>
                      <p className="truncate text-xs text-ink-dim">{item.description}</p>
                    </div>
                  </div>
                  {item.downloads !== null && (
                    <span className="shrink-0 font-mono text-xs tabular-nums text-ink-mid">
                      {formatCompactCount(item.downloads)}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    );
  }

  const anyFeedEnabled = sources.githubMcp || sources.skillsSh || plugins.length > 0 || pluginsLoading;
  const heroLoading =
    (sources.githubMcp && mcpLoading && mcpServers.length === 0) ||
    (sources.skillsSh && skillsLoading && skills.length === 0) ||
    (pluginsLoading && plugins.length === 0);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {!officialMarketplaceConnected && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-copper-dim/50 bg-copper-wash/35 px-3.5 py-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <PublisherMonogram label="Anthropic" seed="anthropic-official" size="sm" />
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink">
                Anthropic official plugin marketplace
                <span className="ml-1.5 font-normal text-ink-dim">
                  — Browse curated first-party and partner plugins alongside MCP servers and skills.
                </span>
              </p>
              {connectOfficialError && (
                <p role="alert" className="mt-1 text-xs text-rose">
                  {connectOfficialError}
                </p>
              )}
            </div>
          </div>
          <Button
            variant="solid"
            tone="copper"
            size="xs"
            disabled={connectingOfficial}
            onClick={onConnectOfficial}
          >
            {connectingOfficial ? "Connecting…" : "Connect Anthropic official"}
          </Button>
        </div>
      )}

      {!anyFeedEnabled ? (
        <Panel className="p-2">
          <Empty
            title="All catalog feeds are disabled"
            hint="Enable GitHub MCP, Skills directory, or connect a plugin marketplace in Sources."
            action={
              <Button size="xs" onClick={onOpenSources}>
                Open sources
              </Button>
            }
          />
        </Panel>
      ) : (
        <SpotlightHero
          layout={spotlight}
          loading={heroLoading}
          installed={installed}
          onSelect={onSelect}
        />
      )}

      {sources.githubMcp && (
        <section>
          <ShelfHeader
            title="GitHub MCP servers"
            count={mcpServers.length}
            onSeeAll={() => onOpenSection("github-mcp")}
          />
          {mcpError ? (
            <FeedErrorCard
              label="GitHub MCP registry unavailable"
              error={mcpError}
              onRetry={onRetryMcp}
            />
          ) : mcpLoading && mcpServers.length === 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="h-32 animate-pulse rounded-xl border border-line bg-raised"
                />
              ))}
            </div>
          ) : shelfMcpServers.length === 0 ? (
            <Panel className="p-4 text-xs text-ink-dim">No GitHub MCP servers loaded yet.</Panel>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {shelfMcpServers.map((item) => (
                <McpServerCard
                  key={item.id}
                  item={item}
                  installed={installed.mcpKeys.has(item.serverKey)}
                  onClick={() => onSelect({ kind: "mcp", item })}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {sources.skillsSh && (
        <section>
          <ShelfHeader
            title="Agent skills leaderboard"
            subtitle="8-week install trend on skills.sh"
            count={skills.length}
            onSeeAll={() => onOpenSection("skills")}
          />
          {skillsError ? (
            <FeedErrorCard
              label="Skills directory unavailable"
              error={skillsError}
              onRetry={onRetrySkills}
            />
          ) : skillsLoading && skills.length === 0 ? (
            <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-13 animate-pulse px-3.5 py-2.5" />
              ))}
            </div>
          ) : skills.length === 0 ? (
            <Panel className="p-4 text-xs text-ink-dim">No skills loaded yet.</Panel>
          ) : (
            <div className="divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
              {skills.slice(0, 6).map((item, idx) => (
                <SkillLeaderboardRow
                  key={item.id}
                  item={item}
                  rank={idx + 1}
                  installed={installed.skillIds.has(item.skillId)}
                  onClick={() => onSelect({ kind: "skill", item })}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {pluginsError ? (
        <FeedErrorCard
          label="Plugin catalog unavailable"
          error={pluginsError}
          onRetry={onRetryPlugins}
        />
      ) : (
        categoryGroups.length > 0 && (
          <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-center gap-1.5 border-t border-line-soft pt-4">
              <span className="mr-1 text-xs font-medium text-ink-faint">Plugin categories</span>
              {categoryGroups.map((group) => (
                <Button
                  key={group.category}
                  size="xs"
                  variant="outline"
                  onClick={() => onOpenSection(`cat:${group.category}`)}
                >
                  {`${group.category} (${group.entries.length})`}
                </Button>
              ))}
            </div>

            {categoryGroups.map((group) => (
              <section key={group.category}>
                <ShelfHeader
                  title={group.category}
                  count={group.entries.length}
                  onSeeAll={() => onOpenSection(`cat:${group.category}`)}
                />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {group.entries.slice(0, 6).map((item) => (
                    <PluginCard
                      key={item.id}
                      item={item}
                      installed={installed.pluginIds.has(item.id)}
                      onClick={() => onSelect({ kind: "plugin", item })}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )
      )}
    </div>
  );
}
