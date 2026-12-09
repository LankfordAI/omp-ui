// Sources & marketplace management slide-over drawer for Customizations Store (#1641).
import { useState } from "react";
import type {
  CustomizationsSourcePrefs,
  OmpMarketplaceSummary,
} from "@omp-ui/core/customizations-types";
import { backend, displayMessage } from "../../backend";
import { Button, IconButton, IconClose, Panel, Switch } from "../ui";

export function SourcesDrawer({
  sources,
  marketplaces,
  projectCwd,
  onClose,
  onUpdated,
}: {
  sources: CustomizationsSourcePrefs;
  marketplaces: readonly OmpMarketplaceSummary[];
  projectCwd: string | null;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [repoInput, setRepoInput] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleSource = async (key: keyof CustomizationsSourcePrefs, next: boolean) => {
    setBusy(`source:${key}`);
    setError(null);
    try {
      await backend.setCustomizationsSources({ ...sources, [key]: next });
      onUpdated();
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const manageMarketplace = async (action: "add" | "remove" | "update", target?: string) => {
    setBusy(`mp:${action}:${target ?? ""}`);
    setError(null);
    try {
      const res = await backend.customizationsManageMarketplace({
        action,
        target: target ?? null,
        projectCwd,
      });
      if (!res.ok) {
        setError(res.output || `Marketplace ${action} failed`);
      } else {
        if (action === "add") setRepoInput("");
        onUpdated();
      }
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Customization sources"
      className="fixed inset-0 z-50 flex justify-end bg-void/60"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-md flex-col border-l border-line bg-surface shadow-2xl">
        <header className="flex items-center justify-between gap-2 border-b border-line bg-void px-4 py-3">
          <div>
            <p className="chrome-label text-ink-faint">Customizations</p>
            <h2 className="font-display text-sm font-semibold tracking-tight text-ink">Sources</h2>
          </div>
          <IconButton label="Close sources" onClick={onClose}>
            <IconClose />
          </IconButton>
        </header>

        <div className="flex flex-1 flex-col gap-5 overflow-y-auto p-4">
          {error && (
            <Panel className="border-rose/40 bg-rose-wash/20 p-3 text-xs text-rose">
              {error}
            </Panel>
          )}

          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold text-ink-mid">Built-in feeds</h3>
            <Panel className="divide-y divide-line">
              <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">GitHub MCP registry</p>
                  <p className="text-xs text-ink-dim">Browse hosted and local MCP servers</p>
                </div>
                <Switch
                  on={sources.githubMcp}
                  disabled={busy !== null}
                  label="GitHub MCP registry"
                  onChange={(next) => void toggleSource("githubMcp", next)}
                />
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">Skills directory</p>
                  <p className="text-xs text-ink-dim">Browse skills.sh leaderboards and previews</p>
                </div>
                <Switch
                  on={sources.skillsSh}
                  disabled={busy !== null}
                  label="Skills directory"
                  onChange={(next) => void toggleSource("skillsSh", next)}
                />
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">Skillshare registry</p>
                  <p className="text-xs text-ink-dim">Search community skills on skills.omp.sh</p>
                </div>
                <Switch
                  on={sources.skillshare}
                  disabled={busy !== null}
                  label="Skillshare registry"
                  onChange={(next) => void toggleSource("skillshare", next)}
                />
              </div>
            </Panel>
          </section>

          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-semibold text-ink-mid">Plugin marketplaces</h3>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const target = repoInput.trim();
                if (target) void manageMarketplace("add", target);
              }}
            >
              <input
                type="text"
                value={repoInput}
                onChange={(e) => setRepoInput(e.target.value)}
                placeholder="Owner/repo or URL"
                aria-label="Marketplace repository"
                className="h-8 min-w-0 flex-1 rounded-md border border-line bg-raised px-2.5 text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
              />
              <Button
                type="submit"
                variant="solid"
                size="sm"
                disabled={busy !== null || repoInput.trim().length === 0}
              >
                Add
              </Button>
            </form>

            {marketplaces.length === 0 ? (
              <Panel className="p-3 text-xs text-ink-dim">
                No plugin marketplaces connected yet.
              </Panel>
            ) : (
              <Panel className="divide-y divide-line">
                {marketplaces.map((mp) => (
                  <div key={mp.name} className="flex items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-ink">{mp.name}</p>
                      <p className="truncate font-mono text-xs text-ink-dim">{mp.source}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="xs"
                        disabled={busy !== null}
                        onClick={() => void manageMarketplace("update", mp.name)}
                      >
                        Update
                      </Button>
                      <Button
                        size="xs"
                        tone="rose"
                        disabled={busy !== null}
                        onClick={() => void manageMarketplace("remove", mp.name)}
                      >
                        Remove
                      </Button>
                    </div>
                  </div>
                ))}
              </Panel>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
