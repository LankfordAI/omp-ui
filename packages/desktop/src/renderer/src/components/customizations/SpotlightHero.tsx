// Spotlight hero banner for the Customizations Store Discover view (#1641).
import { useState } from "react";
import type {
  GitHubMcpServerItem,
  OmpPluginCatalogEntry,
  SkillsShItem,
} from "@omp-ui/core/customizations-types";
import { ChoiceCapsule, Chip, Empty, Panel } from "../ui";

export type SpotlightSelection =
  | { kind: "mcp"; item: GitHubMcpServerItem }
  | { kind: "plugin"; item: OmpPluginCatalogEntry }
  | { kind: "skill"; item: SkillsShItem };

type SpotlightTab = "mcp" | "plugins" | "skills";

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function SpotlightHero({
  mcpServers,
  plugins,
  skills,
  mcpLoading,
  pluginsLoading,
  skillsLoading,
  onSelect,
}: {
  mcpServers: readonly GitHubMcpServerItem[];
  plugins: readonly OmpPluginCatalogEntry[];
  skills: readonly SkillsShItem[];
  mcpLoading: boolean;
  pluginsLoading: boolean;
  skillsLoading: boolean;
  onSelect: (sel: SpotlightSelection) => void;
}) {
  const [tab, setTab] = useState<SpotlightTab>("mcp");

  const mcpTop = mcpServers.slice(0, 6);
  const pluginsTop = plugins.slice(0, 6);
  const officialSkills = skills.filter((s) => s.isOfficial);
  const skillsTop = (officialSkills.length > 0 ? officialSkills : skills).slice(0, 6);

  const loading =
    (tab === "mcp" && mcpLoading && mcpTop.length === 0) ||
    (tab === "plugins" && pluginsLoading && pluginsTop.length === 0) ||
    (tab === "skills" && skillsLoading && skillsTop.length === 0);

  return (
    <Panel className="p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="chrome-label text-ink-faint">Spotlight</p>
          <h2 className="text-sm font-semibold text-ink">Featured customizations</h2>
        </div>
        <ChoiceCapsule
          label="Spotlight feed"
          value={tab}
          onChange={setTab}
          options={[
            { value: "mcp", label: "Top GitHub MCPs" },
            { value: "plugins", label: "Anthropic plugins" },
            { value: "skills", label: "Official skills" },
          ]}
        />
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg border border-line bg-surface/60" />
          ))}
        </div>
      ) : tab === "mcp" ? (
        mcpTop.length === 0 ? (
          <Empty title="No GitHub MCP servers loaded yet." />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {mcpTop.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect({ kind: "mcp", item })}
                className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-sm font-medium text-ink">{item.title}</span>
                  {item.stars > 0 && (
                    <Chip tone="neutral" className="shrink-0 font-mono">
                      ★ {formatCompactCount(item.stars)}
                    </Chip>
                  )}
                </div>
                <p className="line-clamp-2 text-xs text-ink-dim">
                  {item.description || "MCP server from the GitHub registry"}
                </p>
              </button>
            ))}
          </div>
        )
      ) : tab === "plugins" ? (
        pluginsTop.length === 0 ? (
          <Empty title="No plugins loaded yet." />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {pluginsTop.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect({ kind: "plugin", item })}
                className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-sm font-medium text-ink">{item.displayName}</span>
                  {item.category && (
                    <Chip tone="iris" className="shrink-0">
                      {item.category}
                    </Chip>
                  )}
                </div>
                <p className="line-clamp-2 text-xs text-ink-dim">
                  {item.description || item.marketplace}
                </p>
              </button>
            ))}
          </div>
        )
      ) : skillsTop.length === 0 ? (
        <Empty title="No skills loaded yet." />
      ) : (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {skillsTop.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect({ kind: "skill", item })}
              className="flex flex-col justify-between gap-1.5 rounded-lg border border-line bg-surface p-3 text-left transition-colors hover:border-line-strong hover:bg-hover"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="truncate text-sm font-medium text-ink">{item.name}</span>
                <Chip tone="signal" className="shrink-0 font-mono">
                  {formatCompactCount(item.installs)}
                </Chip>
              </div>
              <p className="truncate font-mono text-xs text-ink-dim">{item.source}</p>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}
