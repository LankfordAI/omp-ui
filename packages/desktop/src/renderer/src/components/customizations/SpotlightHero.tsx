// Editorial split Spotlight hero for the Customizations Store Discover view (#1645).
import { useEffect, useMemo, useState } from "react";
import {
  OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
  type GitHubMcpServerItem,
  type OmpPluginCatalogEntry,
  type SkillsShItem,
} from "@omp-ui/core/customizations-types";
import { cn } from "../../lib/cn";
import { identityWash } from "../../lib/project-colors";
import { Button, Chip } from "../ui";
import {
  deriveMcpOwner,
  deriveSkillOwner,
  formatCompactCount,
  formatMcpSubtitle,
  PublisherMonogram,
  SkillSparkline,
  StarCount,
  type InstalledCustomizationsIndex,
} from "./shared";

export type SpotlightSelection =
  | { kind: "mcp"; item: GitHubMcpServerItem }
  | { kind: "plugin"; item: OmpPluginCatalogEntry }
  | { kind: "skill"; item: SkillsShItem };

export interface SpotlightLayout {
  leadPool: SpotlightSelection[];
  sidePicks: SpotlightSelection[];
  excludedMcpIds: ReadonlySet<string>;
}

/**
 * Pure selector building the Editorial Storefront split hero:
 * - Left lead pool: up to 3 top starred GitHub MCPs, falling back to top plugins or skills
 *   when GitHub MCP is disabled or empty.
 * - Right side picks (up to 2):
 *   1. Top official Agent Skill (or top overall skill), when not already the sole lead feed.
 *   2. First-party / bundled plugin if plugins are loaded, otherwise the next distinct GitHub MCP
 *      not already occupying index 0 of the lead pool.
 * - `excludedMcpIds`: MCP IDs shown in the hero (lead pool + side picks) so DiscoverShelves
 *   can omit duplicates from the first MCP shelf when `mcpServers.length > 6`.
 */
export function selectSpotlightItems({
  mcpServers,
  plugins,
  skills,
}: {
  mcpServers: readonly GitHubMcpServerItem[];
  plugins: readonly OmpPluginCatalogEntry[];
  skills: readonly SkillsShItem[];
}): SpotlightLayout {
  const leadPool: SpotlightSelection[] = [];
  const sidePicks: SpotlightSelection[] = [];
  const usedMcpIds = new Set<string>();
  const usedPluginIds = new Set<string>();
  const usedSkillIds = new Set<string>();

  const sortedSkills = [...skills];
  const officialSkill = sortedSkills.find((s) => s.isOfficial) ?? sortedSkills[0] ?? null;
  const firstPartyPlugin =
    plugins.find(
      (p) => p.bundledKind !== null || p.marketplace === OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
    ) ??
    plugins[0] ??
    null;

  if (mcpServers.length > 0) {
    // Reserve one slot for the second side pick if no plugins are loaded and we have > 1 MCP.
    const reserveSideMcp = firstPartyPlugin === null && mcpServers.length >= 2 ? mcpServers[1]! : null;
    for (const srv of mcpServers) {
      if (leadPool.length >= 3) break;
      if (reserveSideMcp && srv.id === reserveSideMcp.id) continue;
      leadPool.push({ kind: "mcp", item: srv });
      usedMcpIds.add(srv.id);
    }
    // If reserving left fewer than 1 lead (shouldn't happen), fall back.
    if (leadPool.length === 0 && reserveSideMcp) {
      leadPool.push({ kind: "mcp", item: reserveSideMcp });
      usedMcpIds.add(reserveSideMcp.id);
    }

    if (officialSkill) {
      sidePicks.push({ kind: "skill", item: officialSkill });
      usedSkillIds.add(officialSkill.id);
    }

    if (firstPartyPlugin) {
      sidePicks.push({ kind: "plugin", item: firstPartyPlugin });
      usedPluginIds.add(firstPartyPlugin.id);
    } else if (reserveSideMcp && !usedMcpIds.has(reserveSideMcp.id)) {
      sidePicks.push({ kind: "mcp", item: reserveSideMcp });
      usedMcpIds.add(reserveSideMcp.id);
    } else {
      // Fall back to a second skill if no second MCP or plugin exists.
      const secondSkill = sortedSkills.find((s) => !usedSkillIds.has(s.id));
      if (secondSkill) {
        sidePicks.push({ kind: "skill", item: secondSkill });
        usedSkillIds.add(secondSkill.id);
      }
    }
  } else if (plugins.length > 0) {
    for (const plugin of plugins.slice(0, 3)) {
      leadPool.push({ kind: "plugin", item: plugin });
      usedPluginIds.add(plugin.id);
    }
    if (officialSkill) {
      sidePicks.push({ kind: "skill", item: officialSkill });
      usedSkillIds.add(officialSkill.id);
    }
    const extraPlugin = plugins.find((p) => !usedPluginIds.has(p.id));
    if (extraPlugin) {
      sidePicks.push({ kind: "plugin", item: extraPlugin });
      usedPluginIds.add(extraPlugin.id);
    } else {
      const secondSkill = sortedSkills.find((s) => !usedSkillIds.has(s.id));
      if (secondSkill) {
        sidePicks.push({ kind: "skill", item: secondSkill });
        usedSkillIds.add(secondSkill.id);
      }
    }
  } else if (skills.length > 0) {
    const leadSkills = (skills.filter((s) => s.isOfficial).length > 0
      ? skills.filter((s) => s.isOfficial)
      : skills
    ).slice(0, 3);
    for (const sk of leadSkills) {
      leadPool.push({ kind: "skill", item: sk });
      usedSkillIds.add(sk.id);
    }
    for (const sk of skills) {
      if (sidePicks.length >= 2) break;
      if (usedSkillIds.has(sk.id)) continue;
      sidePicks.push({ kind: "skill", item: sk });
      usedSkillIds.add(sk.id);
    }
  }

  return {
    leadPool,
    sidePicks,
    excludedMcpIds: usedMcpIds,
  };
}

function isSelectionInstalled(
  sel: SpotlightSelection,
  installed: InstalledCustomizationsIndex,
): boolean {
  if (sel.kind === "mcp") return installed.mcpKeys.has(sel.item.serverKey);
  if (sel.kind === "plugin") return installed.pluginIds.has(sel.item.id);
  return installed.skillIds.has(sel.item.skillId);
}

function leadVisualMeta(sel: SpotlightSelection): {
  title: string;
  subtitle: string;
  description: string;
  seed: string;
  kicker: string;
} {
  if (sel.kind === "mcp") {
    return {
      title: sel.item.title,
      subtitle: formatMcpSubtitle(sel.item),
      description: sel.item.description || "MCP server from the GitHub registry",
      seed: deriveMcpOwner(sel.item),
      kicker: "Featured MCP server",
    };
  }
  if (sel.kind === "plugin") {
    return {
      title: sel.item.displayName,
      subtitle: sel.item.author ?? sel.item.marketplace,
      description: sel.item.description || sel.item.marketplace,
      seed: `${sel.item.marketplace}:${sel.item.author ?? sel.item.name}`,
      kicker: sel.item.bundledKind !== null ? "First-party plugin" : "Featured plugin",
    };
  }
  return {
    title: sel.item.name,
    subtitle: sel.item.source,
    description: `${formatCompactCount(sel.item.installs)} installs on skills.sh`,
    seed: deriveSkillOwner(sel.item),
    kicker: sel.item.isOfficial ? "Official agent skill" : "Featured agent skill",
  };
}

function SidePickCard({
  selection,
  installed,
  onSelect,
}: {
  selection: SpotlightSelection;
  installed: boolean;
  onSelect: (sel: SpotlightSelection) => void;
}) {
  if (selection.kind === "skill") {
    const item = selection.item;
    const owner = deriveSkillOwner(item);
    return (
      <button
        type="button"
        onClick={() => onSelect(selection)}
        className="flex flex-1 flex-col justify-between gap-2 rounded-xl border border-line bg-raised p-3.5 text-left transition-colors hover:border-line-strong hover:bg-overlay"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-faint">
            {`Top agent skill · ${formatCompactCount(item.installs)} installs`}
          </span>
          {installed ? (
            <Chip tone="signal">Installed</Chip>
          ) : item.isOfficial ? (
            <Chip tone="iris">Official</Chip>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <PublisherMonogram label={item.name} seed={owner} size="md" />
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink">{item.name}</p>
              <p className="truncate font-mono text-xs text-ink-faint">{item.source}</p>
            </div>
          </div>
          <SkillSparkline values={item.weeklyInstalls} width={56} height={18} />
        </div>
      </button>
    );
  }

  if (selection.kind === "plugin") {
    const item = selection.item;
    const seed = `${item.marketplace}:${item.author ?? item.name}`;
    return (
      <button
        type="button"
        onClick={() => onSelect(selection)}
        className="flex flex-1 flex-col justify-between gap-2 rounded-xl border border-line bg-raised p-3.5 text-left transition-colors hover:border-line-strong hover:bg-overlay"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-faint">
            {item.bundledKind !== null ? "First-party plugin" : "Featured plugin"}
          </span>
          {installed ? (
            <Chip tone="signal">Installed</Chip>
          ) : item.category ? (
            <Chip tone="neutral">{item.category}</Chip>
          ) : null}
        </div>
        <div className="flex items-center gap-2.5">
          <PublisherMonogram label={item.displayName} seed={seed} size="md" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-ink">{item.displayName}</p>
            <p className="truncate text-xs text-ink-dim">
              {item.description || item.marketplace}
            </p>
          </div>
        </div>
      </button>
    );
  }

  const item = selection.item;
  const owner = deriveMcpOwner(item);
  const firstTransport = item.transports[0];
  return (
    <button
      type="button"
      onClick={() => onSelect(selection)}
      className="flex flex-1 flex-col justify-between gap-2 rounded-xl border border-line bg-raised p-3.5 text-left transition-colors hover:border-line-strong hover:bg-overlay"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-faint">
          {firstTransport ? firstTransport.label : "GitHub MCP server"}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          {installed && <Chip tone="signal">Installed</Chip>}
          <StarCount stars={item.stars} />
        </div>
      </div>
      <div className="flex items-center gap-2.5">
        <PublisherMonogram label={item.title} seed={owner} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink">{item.title}</p>
          <p className="truncate text-xs text-ink-dim">
            {item.description || formatMcpSubtitle(item)}
          </p>
        </div>
      </div>
    </button>
  );
}

export function SpotlightHero({
  layout,
  loading,
  installed,
  onSelect,
}: {
  layout: SpotlightLayout;
  loading: boolean;
  installed: InstalledCustomizationsIndex;
  onSelect: (sel: SpotlightSelection) => void;
}) {
  const [leadIndex, setLeadIndex] = useState(0);

  useEffect(() => {
    if (leadIndex >= layout.leadPool.length && layout.leadPool.length > 0) {
      setLeadIndex(0);
    }
  }, [leadIndex, layout.leadPool.length]);

  const activeLead = layout.leadPool[leadIndex] ?? layout.leadPool[0] ?? null;

  const washStyle = useMemo(() => {
    if (!activeLead) return undefined;
    const { seed } = leadVisualMeta(activeLead);
    const wash = identityWash(seed);
    return {
      backgroundImage: `radial-gradient(280px 140px at 96% 0%, ${wash.backgroundColor}, transparent 75%)`,
    };
  }, [activeLead]);

  if (loading && activeLead === null) {
    return (
      <section aria-label="Featured customizations" className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.38fr)_minmax(0,1fr)]">
        <div className="h-48 animate-pulse rounded-xl border border-line bg-raised" />
        <div className="flex flex-col gap-3">
          <div className="h-22.5 animate-pulse rounded-xl border border-line bg-raised" />
          <div className="h-22.5 animate-pulse rounded-xl border border-line bg-raised" />
        </div>
      </section>
    );
  }

  if (activeLead === null) {
    return null;
  }

  const meta = leadVisualMeta(activeLead);
  const leadInstalled = isSelectionInstalled(activeLead, installed);

  return (
    <section
      aria-label="Featured customizations"
      className={cn(
        "grid grid-cols-1 gap-3",
        layout.sidePicks.length > 0 && "lg:grid-cols-[minmax(0,1.38fr)_minmax(0,1fr)]",
      )}
    >
      <div
        style={washStyle}
        className="flex flex-col justify-between gap-4 rounded-xl border border-line-strong bg-raised p-5"
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <PublisherMonogram label={meta.title} seed={meta.seed} size="lg" />
              <div className="min-w-0">
                <p className="chrome-label text-ink-faint">{meta.kicker}</p>
                <h2 className="truncate font-display text-lg font-semibold tracking-tight text-ink">
                  {meta.title}
                </h2>
                <p className="truncate font-mono text-xs text-ink-dim">{meta.subtitle}</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {leadInstalled && <Chip tone="signal">Installed</Chip>}
              {activeLead.kind === "mcp" && <StarCount stars={activeLead.item.stars} />}
              {activeLead.kind === "skill" && (
                <span className="font-mono text-xs tabular-nums text-ink-mid">
                  {formatCompactCount(activeLead.item.installs)}
                </span>
              )}
            </div>
          </div>

          <p className="line-clamp-3 text-sm leading-relaxed text-ink-dim">{meta.description}</p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {layout.leadPool.length > 1 && (
              <div
                className="flex items-center gap-1 pr-1"
                role="tablist"
                aria-label="Featured items"
              >
                {layout.leadPool.map((entry, idx) => {
                  const selected = idx === leadIndex;
                  const entryTitle = leadVisualMeta(entry).title;
                  return (
                    <button
                      key={`${entry.kind}:${entry.item.id}`}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      aria-label={`Feature ${idx + 1}: ${entryTitle}`}
                      onClick={() => setLeadIndex(idx)}
                      className={cn(
                        "h-1.5 rounded-full transition-all",
                        selected ? "w-5 bg-ink" : "w-2.5 bg-line-strong hover:bg-ink-faint",
                      )}
                    />
                  );
                })}
              </div>
            )}

            {activeLead.kind === "mcp" && (
              <>
                {activeLead.item.transports.slice(0, 2).map((t) => (
                  <Chip key={t.id} tone="neutral">
                    {t.label}
                  </Chip>
                ))}
                {activeLead.item.language && (
                  <Chip tone="neutral">{activeLead.item.language}</Chip>
                )}
              </>
            )}
            {activeLead.kind === "plugin" && (
              <>
                {activeLead.item.category && (
                  <Chip tone="neutral">{activeLead.item.category}</Chip>
                )}
                {activeLead.item.hasLsp && <Chip tone="neutral">LSP</Chip>}
              </>
            )}
            {activeLead.kind === "skill" && (
              <SkillSparkline values={activeLead.item.weeklyInstalls} width={64} height={18} />
            )}
          </div>

          <Button
            variant="solid"
            size="xs"
            onClick={() => onSelect(activeLead)}
          >
            {leadInstalled ? "Configure" : "Inspect & add"}
          </Button>
        </div>
      </div>

      {layout.sidePicks.length > 0 && (
        <div className="flex flex-col gap-3">
          {layout.sidePicks.map((pick) => (
            <SidePickCard
              key={`${pick.kind}:${pick.item.id}`}
              selection={pick}
              installed={isSelectionInstalled(pick, installed)}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </section>
  );
}
