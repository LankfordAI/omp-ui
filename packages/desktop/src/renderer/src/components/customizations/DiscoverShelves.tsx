// Discover shelves & global search results for Customizations Store (#1641).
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
import { Button, Chip, Empty, Panel } from "../ui";
import { SpotlightHero, type SpotlightSelection } from "./SpotlightHero";

export type SelectedCustomization =
  | SpotlightSelection
  | { kind: "skillshare"; item: SkillshareSearchItem };

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function ShelfHeader({
  title,
  count,
  onSeeAll,
}: {
  title: string;
  count: number;
  onSeeAll?: () => void;
}) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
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
  officialMarketplaceConnected,
  connectingOfficial,
  connectOfficialError,
  onConnectOfficial,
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
  officialMarketplaceConnected: boolean;
  connectingOfficial: boolean;
  connectOfficialError: string | null;
  onConnectOfficial: () => void;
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
      <div className="flex flex-col gap-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">
            {searchLoading
              ? `Searching for "${trimmedQuery}"…`
              : `${totalResults} result${totalResults === 1 ? "" : "s"} for "${trimmedQuery}"`}
          </h2>
        </div>

        {!searchLoading && totalResults === 0 && (
          <Empty
            title="No matching customizations"
            hint="Try a shorter keyword or enable additional feeds in Sources."
          />
        )}

        {sources.githubMcp && searchMcpServers.length > 0 && (
          <section>
            <ShelfHeader title="GitHub MCP servers" count={searchMcpServers.length} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {searchMcpServers.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "mcp", item })}
                  className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{item.title}</span>
                    {item.stars > 0 && (
                      <Chip tone="neutral" className="shrink-0 font-mono">
                        ★ {formatCount(item.stars)}
                      </Chip>
                    )}
                  </div>
                  <p className="line-clamp-2 text-xs text-ink-dim">{item.description}</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {matchingPlugins.length > 0 && (
          <section>
            <ShelfHeader title="Plugins" count={matchingPlugins.length} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {matchingPlugins.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "plugin", item })}
                  className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{item.displayName}</span>
                    {item.category && (
                      <Chip tone="iris" className="shrink-0">
                        {item.category}
                      </Chip>
                    )}
                  </div>
                  <p className="line-clamp-2 text-xs text-ink-dim">{item.description}</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {sources.skillsSh && searchSkills.length > 0 && (
          <section>
            <ShelfHeader title="Agent skills" count={searchSkills.length} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {searchSkills.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "skill", item })}
                  className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{item.name}</span>
                    <Chip tone="signal" className="shrink-0 font-mono">
                      {formatCount(item.installs)}
                    </Chip>
                  </div>
                  <p className="truncate font-mono text-xs text-ink-dim">{item.source}</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {sources.skillshare && searchSkillshare.length > 0 && (
          <section>
            <ShelfHeader title="Skillshare registry" count={searchSkillshare.length} />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {searchSkillshare.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "skillshare", item })}
                  className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <span className="truncate text-sm font-medium text-ink">{item.name}</span>
                  <p className="line-clamp-2 text-xs text-ink-dim">{item.description}</p>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {!officialMarketplaceConnected && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 border-copper/40 bg-copper-wash/20 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">
              Connect Anthropic official plugin marketplace
            </p>
            <p className="text-xs text-ink-dim">
              Add the official marketplace to browse first-party and bundled plugins alongside GitHub MCPs and skills.
            </p>
            {connectOfficialError && (
              <p role="alert" className="mt-1 text-xs text-rose">
                {connectOfficialError}
              </p>
            )}
          </div>
          <Button
            variant="solid"
            tone="copper"
            size="sm"
            disabled={connectingOfficial}
            onClick={onConnectOfficial}
          >
            {connectingOfficial ? "Connecting…" : "Connect Anthropic official"}
          </Button>
        </Panel>
      )}

      <SpotlightHero
        mcpServers={mcpServers}
        plugins={plugins}
        skills={skills}
        mcpLoading={mcpLoading}
        pluginsLoading={pluginsLoading}
        skillsLoading={skillsLoading}
        onSelect={onSelect}
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs font-medium text-ink-faint">Browse all</span>
        {sources.githubMcp && (
          <Button size="xs" variant="outline" onClick={() => onOpenSection("github-mcp")}>
            MCP servers
          </Button>
        )}
        {sources.skillsSh && (
          <Button size="xs" variant="outline" onClick={() => onOpenSection("skills")}>
            Agent skills
          </Button>
        )}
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
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-24 animate-pulse rounded-lg border border-line bg-panel" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {mcpServers.slice(0, 6).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "mcp", item })}
                  className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{item.title}</span>
                    {item.stars > 0 && (
                      <Chip tone="neutral" className="shrink-0 font-mono">
                        ★ {formatCount(item.stars)}
                      </Chip>
                    )}
                  </div>
                  <p className="line-clamp-2 text-xs text-ink-dim">
                    {item.description || "MCP server"}
                  </p>
                  <div className="flex flex-wrap gap-1">
                    {item.transports.slice(0, 2).map((t) => (
                      <Chip key={t.id} tone="neutral">
                        {t.badge}
                      </Chip>
                    ))}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {sources.skillsSh && (
        <section>
          <ShelfHeader
            title="Agent skills"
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
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-20 animate-pulse rounded-lg border border-line bg-panel" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {skills.slice(0, 6).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "skill", item })}
                  className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{item.name}</span>
                    <Chip tone="signal" className="shrink-0 font-mono">
                      {formatCount(item.installs)}
                    </Chip>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs text-ink-dim">{item.source}</span>
                    {item.isOfficial && <Chip tone="iris">Official</Chip>}
                  </div>
                </button>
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
        categoryGroups.map((group) => (
          <section key={group.category}>
            <ShelfHeader
              title={group.category}
              count={group.entries.length}
              onSeeAll={() => onOpenSection(`cat:${group.category}`)}
            />
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {group.entries.slice(0, 6).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect({ kind: "plugin", item })}
                  className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="truncate text-sm font-medium text-ink">{item.displayName}</span>
                    {item.bundledKind !== null && (
                      <Chip tone="signal" className="shrink-0">
                        Bundled
                      </Chip>
                    )}
                  </div>
                  <p className="line-clamp-2 text-xs text-ink-dim">
                    {item.description || item.marketplace}
                  </p>
                </button>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
