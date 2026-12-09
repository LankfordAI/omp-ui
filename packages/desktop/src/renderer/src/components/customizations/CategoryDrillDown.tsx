// Section drill-down view for Customizations Store (#1645).
import { useEffect, useMemo, useState } from "react";
import {
  groupPluginsByCategory,
  OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
  type GitHubMcpServerItem,
  type OmpPluginCatalogEntry,
  type SkillshareSearchItem,
  type SkillsShFeed,
  type SkillsShItem,
} from "@omp-ui/core/customizations-types";
import { backend, displayMessage } from "../../backend";
import { fuzzyBest } from "../../lib/fuzzy";
import type { CustomizationsSection } from "../../store";
import { Button, ChoiceCapsule, Empty, IconSearch, Panel } from "../ui";
import type { SelectedCustomization } from "./DiscoverShelves";
import {
  formatCompactCount,
  McpServerCard,
  PluginCard,
  PublisherMonogram,
  SkillLeaderboardRow,
  type InstalledCustomizationsIndex,
} from "./shared";

type McpFilter = "all" | "remote" | "stdio";
type SkillsSourceTab = "all-time" | "trending" | "skillshare";
type CategorySort = "bundled" | "az";

export function CategoryDrillDown({
  section,
  projectCwd,
  installed,
  mcpServers,
  mcpNextCursor,
  mcpLoadingMore,
  mcpError,
  onLoadMoreMcp,
  skills,
  skillsFeed,
  skillsHasMore,
  skillsLoadingMore,
  skillsError,
  onChangeSkillsFeed,
  onLoadMoreSkills,
  plugins,
  onBack,
  onSelect,
}: {
  section: CustomizationsSection;
  projectCwd: string | null;
  installed: InstalledCustomizationsIndex;
  mcpServers: readonly GitHubMcpServerItem[];
  mcpNextCursor: string | null;
  mcpLoadingMore: boolean;
  mcpError?: string | null;
  onLoadMoreMcp: () => void;
  skills: readonly SkillsShItem[];
  skillsFeed: SkillsShFeed;
  skillsHasMore: boolean;
  skillsLoadingMore: boolean;
  skillsError?: string | null;
  onChangeSkillsFeed: (feed: SkillsShFeed) => void;
  onLoadMoreSkills: () => void;
  plugins: readonly OmpPluginCatalogEntry[];
  onBack: () => void;
  onSelect: (sel: SelectedCustomization) => void;
}) {
  const [query, setQuery] = useState("");
  const [mcpFilter, setMcpFilter] = useState<McpFilter>("all");
  const [skillsTab, setSkillsTab] = useState<SkillsSourceTab>(skillsFeed);
  const [officialOnly, setOfficialOnly] = useState(false);
  const [catSort, setCatSort] = useState<CategorySort>("bundled");
  const [anthropicOnly, setAnthropicOnly] = useState(false);
  const [catLimit, setCatLimit] = useState(24);

  const [skillshareItems, setSkillshareItems] = useState<SkillshareSearchItem[]>([]);
  const [skillshareLoading, setSkillshareLoading] = useState(false);
  const [skillshareError, setSkillshareError] = useState<string | null>(null);

  useEffect(() => {
    setQuery("");
    setCatLimit(24);
  }, [section]);

  useEffect(() => {
    if (section !== "skills" || skillsTab !== "skillshare") return;
    let cancelled = false;
    setSkillshareLoading(true);
    setSkillshareError(null);
    void backend
      .customizationsBrowseSkillshare({ query: query.trim() || "*", projectCwd })
      .then((res) => {
        if (cancelled) return;
        setSkillshareItems(res.items);
        setSkillshareError(res.error ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setSkillshareError(displayMessage(err));
      })
      .finally(() => {
        if (!cancelled) setSkillshareLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [section, skillsTab, query, projectCwd]);

  const sectionTitle =
    section === "github-mcp"
      ? "GitHub MCP servers"
      : section === "skills"
        ? "Agent skills"
        : section.slice(4);

  const filteredMcp = useMemo(() => {
    const q = query.trim().toLowerCase();
    return mcpServers.filter((item) => {
      if (mcpFilter === "remote") {
        if (!item.transports.some((t) => t.transport === "http" || t.transport === "sse")) {
          return false;
        }
      } else if (mcpFilter === "stdio") {
        if (!item.transports.some((t) => t.transport === "stdio")) return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.serverKey.toLowerCase().includes(q) ||
        (item.owner?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [mcpServers, mcpFilter, query]);

  const filteredSkills = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((item) => {
      if (officialOnly && !item.isOfficial) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.source.toLowerCase().includes(q) ||
        item.skillId.toLowerCase().includes(q)
      );
    });
  }, [skills, officialOnly, query]);

  const categoryPlugins = useMemo(() => {
    if (!section.startsWith("cat:")) return [];
    const catName = section.slice(4);
    const groups = groupPluginsByCategory(plugins);
    const group = groups.find((g) => g.category === catName);
    let list = group ? [...group.entries] : [];
    if (anthropicOnly) {
      list = list.filter(
        (p) =>
          p.marketplace === OFFICIAL_ANTHROPIC_MARKETPLACE_NAME || p.bundledKind !== null,
      );
    }
    const q = query.trim();
    if (q) {
      list = list.filter(
        (p) =>
          fuzzyBest(q, [
            { text: p.displayName, weight: 1 },
            { text: p.description, weight: 0.5, report: false },
          ]) !== null,
      );
    }
    if (catSort === "bundled") {
      list.sort((a, b) => {
        const aBundled = a.bundledKind !== null ? 0 : 1;
        const bBundled = b.bundledKind !== null ? 0 : 1;
        return aBundled - bBundled || a.displayName.localeCompare(b.displayName);
      });
    } else {
      list.sort((a, b) => a.displayName.localeCompare(b.displayName));
    }
    return list;
  }, [section, plugins, anthropicOnly, query, catSort]);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5">
      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/95 py-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="xs" onClick={onBack}>
            ← Back to Discover
          </Button>
          <span className="text-ink-faint">/</span>
          <h2 className="font-display text-sm font-semibold tracking-tight text-ink">
            {sectionTitle}
          </h2>
        </div>
        <div className="relative">
          <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Filter ${sectionTitle}…`}
            aria-label={`Filter ${sectionTitle}`}
            className="h-7 w-60 rounded-md border border-line bg-raised pl-7.5 pr-2.5 text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
          />
        </div>
      </div>

      {section === "github-mcp" && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <ChoiceCapsule
              label="Transport filter"
              value={mcpFilter}
              onChange={setMcpFilter}
              options={[
                { value: "all", label: "All" },
                { value: "remote", label: "Hosted remote" },
                { value: "stdio", label: "Local stdio" },
              ]}
            />
          </div>

          {filteredMcp.length === 0 ? (
            <Empty title="No matching MCP servers" />
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filteredMcp.map((item) => (
                <McpServerCard
                  key={item.id}
                  item={item}
                  installed={installed.mcpKeys.has(item.serverKey)}
                  maxTransports={3}
                  onClick={() => onSelect({ kind: "mcp", item })}
                />
              ))}
            </div>
          )}

          {mcpError && (
            <p role="alert" className="text-center text-xs text-rose">
              {mcpError}
            </p>
          )}
          {mcpNextCursor !== null && (
            <div className="flex justify-center pt-2">
              <Button disabled={mcpLoadingMore} onClick={onLoadMoreMcp}>
                {mcpLoadingMore ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
        </>
      )}

      {section === "skills" && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ChoiceCapsule
              label="Skills feed"
              value={skillsTab}
              onChange={(next) => {
                setSkillsTab(next);
                if (next === "all-time" || next === "trending") {
                  onChangeSkillsFeed(next);
                }
              }}
              options={[
                { value: "all-time", label: "All time" },
                { value: "trending", label: "Trending (24h)" },
                { value: "skillshare", label: "Skillshare" },
              ]}
            />
            {skillsTab !== "skillshare" && (
              <Button
                size="xs"
                selected={officialOnly}
                tone="iris"
                onClick={() => setOfficialOnly((v) => !v)}
              >
                Official publishers only
              </Button>
            )}
          </div>

          {skillsTab === "skillshare" ? (
            skillshareLoading ? (
              <Panel className="p-4 text-xs text-ink-dim">Searching Skillshare…</Panel>
            ) : skillshareError ? (
              <Empty title="Skillshare search failed" hint={skillshareError} />
            ) : skillshareItems.length === 0 ? (
              <Empty
                title="No Skillshare results"
                hint="No community skills matched this query on skills.omp.sh yet."
              />
            ) : (
              <div className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
                {skillshareItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelect({ kind: "skillshare", item })}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-overlay"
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
            )
          ) : filteredSkills.length === 0 ? (
            <Empty title="No matching skills" />
          ) : (
            <>
              <div className="flex flex-col divide-y divide-line-soft overflow-hidden rounded-xl border border-line bg-raised">
                {filteredSkills.map((item, idx) => (
                  <SkillLeaderboardRow
                    key={item.id}
                    item={item}
                    rank={idx + 1}
                    installed={installed.skillIds.has(item.skillId)}
                    onClick={() => onSelect({ kind: "skill", item })}
                  />
                ))}
              </div>
              {skillsError && (
                <p role="alert" className="text-center text-xs text-rose">
                  {skillsError}
                </p>
              )}
              {skillsHasMore && (
                <div className="flex justify-center pt-2">
                  <Button disabled={skillsLoadingMore} onClick={onLoadMoreSkills}>
                    {skillsLoadingMore ? "Loading…" : "Load more"}
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {section.startsWith("cat:") && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ChoiceCapsule
              label="Sort plugins"
              value={catSort}
              onChange={setCatSort}
              options={[
                { value: "bundled", label: "Bundled first" },
                { value: "az", label: "A–Z" },
              ]}
            />
            <Button
              size="xs"
              selected={anthropicOnly}
              tone="iris"
              onClick={() => setAnthropicOnly((v) => !v)}
            >
              Anthropic first-party & bundled only
            </Button>
          </div>

          {categoryPlugins.length === 0 ? (
            <Empty title="No matching plugins in this category" />
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {categoryPlugins.slice(0, catLimit).map((item) => (
                  <PluginCard
                    key={item.id}
                    item={item}
                    installed={installed.pluginIds.has(item.id)}
                    onClick={() => onSelect({ kind: "plugin", item })}
                  />
                ))}
              </div>
              {categoryPlugins.length > catLimit && (
                <div className="flex justify-center pt-2">
                  <Button onClick={() => setCatLimit((n) => n + 24)}>Show 24 more</Button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
