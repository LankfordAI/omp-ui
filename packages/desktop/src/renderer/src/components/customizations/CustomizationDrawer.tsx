// Detail & install slide-over drawer for Customizations Store (#1641).
import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildRedactedMcpPreview,
  deriveDefaultServerKey,
  OFFICIAL_ANTHROPIC_MARKETPLACE_NAME,
  type CustomizationScope,
  type CustomizationsStatus,
  type GitHubMcpTransportOption,
  type SkillsShFileContent,
  type SkillsShInstallPreview,
  type SkillsShInstallPreviewFile,
} from "@omp-ui/core/customizations-types";
import { backend, displayMessage } from "../../backend";
import { cn } from "../../lib/cn";
import { Markdown, OpenExternalLink } from "../Markdown";
import { Button, Chip, CopyButton, IconButton, IconClose, Panel } from "../ui";
import type { SelectedCustomization } from "./DiscoverShelves";
import {
  deriveMcpOwner,
  deriveSkillOwner,
  formatCompactCount,
  formatMcpSubtitle,
  PublisherMonogram,
  shortProjectName,
  SkillSparkline,
  StarCount,
  summarizeWeeklyTrend,
} from "./shared";

const SKILL_DESCRIPTION_CLAMP_CHARS = 320;
const SAFE_SKILLS_SH_SEGMENT = /^[A-Za-z0-9._-]+$/;

function formatByteSize(bytes: number): string {
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${bytes.toLocaleString("en-US")} B`;
}

function encodeRepoPath(relPath: string): string {
  return relPath.split("/").map(encodeURIComponent).join("/");
}

function formatInstalledDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function isSafeSkillsShUrlParts(source: string, skillId: string): boolean {
  const parts = source.split("/");
  return (
    parts.length === 2 &&
    parts.every((p) => SAFE_SKILLS_SH_SEGMENT.test(p)) &&
    SAFE_SKILLS_SH_SEGMENT.test(skillId)
  );
}
function sortTransports(
  transports: readonly GitHubMcpTransportOption[],
): GitHubMcpTransportOption[] {
  return [...transports].sort((a, b) => {
    const aRemote = a.transport === "http" || a.transport === "sse" ? 0 : 1;
    const bRemote = b.transport === "http" || b.transport === "sse" ? 0 : 1;
    return aRemote - bRemote;
  });
}
const ACTION_PAST_TENSE: Record<
  "install" | "uninstall" | "enable" | "disable" | "upgrade" | "update",
  string
> = {
  install: "Installed",
  uninstall: "Uninstalled",
  enable: "Enabled",
  disable: "Disabled",
  upgrade: "Upgraded",
  update: "Updated",
};

export function CustomizationDrawer({
  selection,
  scope,
  status,
  projects,
  onClose,
  onMutated,
}: {
  selection: SelectedCustomization;
  scope: CustomizationScope;
  status: CustomizationsStatus | null;
  projects: readonly string[];
  onClose: () => void;
  onMutated: (info: { kind: "mcp" | "plugin" | "skill"; needsRestart: boolean; summary: string }) => void;
}) {
  const [targetScope, setTargetScope] = useState<CustomizationScope>(scope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [output, setOutput] = useState<string | null>(null);

  // MCP form state
  const sortedTransports = useMemo(
    () => (selection.kind === "mcp" ? sortTransports(selection.item.transports) : []),
    [selection],
  );
  const [transportId, setTransportId] = useState<string>(sortedTransports[0]?.id ?? "");
  const [serverKey, setServerKey] = useState<string>(
    selection.kind === "mcp"
      ? selection.item.serverKey || deriveDefaultServerKey(selection.item.id)
      : "",
  );
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [overwriteMcp, setOverwriteMcp] = useState(false);

  // skills.sh preview & inspection state
  const [skillPreview, setSkillPreview] = useState<SkillsShInstallPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [overwriteSkill, setOverwriteSkill] = useState(false);
  const [descExpanded, setDescExpanded] = useState(false);
  const [skillDocOpen, setSkillDocOpen] = useState(true);
  const [skillDocMode, setSkillDocMode] = useState<"rendered" | "raw">("rendered");
  const [inspectedFile, setInspectedFile] = useState<SkillsShInstallPreviewFile | null>(null);
  const [inspectedContent, setInspectedContent] = useState<SkillsShFileContent | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const inspectReqIdRef = useRef(0);

  // skillshare allowScripts confirmation
  const [needsAllowScripts, setNeedsAllowScripts] = useState(false);
  const [allowScriptsConfirmed, setAllowScriptsConfirmed] = useState(false);

  useEffect(() => {
    setTargetScope(scope);
    setError(null);
    setOutput(null);
    setOverwriteMcp(false);
    setOverwriteSkill(false);
    setDescExpanded(false);
    setSkillDocOpen(true);
    setSkillDocMode("rendered");
    inspectReqIdRef.current += 1;
    setInspectedFile(null);
    setInspectedContent(null);
    setInspectLoading(false);
    setInspectError(null);
    setNeedsAllowScripts(false);
    setAllowScriptsConfirmed(false);
    if (selection.kind === "mcp") {
      const sorted = sortTransports(selection.item.transports);
      setTransportId(sorted[0]?.id ?? "");
      setServerKey(selection.item.serverKey || deriveDefaultServerKey(selection.item.id));
      setFieldValues({});
    }
  }, [selection, scope]);

  useEffect(() => {
    inspectReqIdRef.current += 1;
    setInspectedFile(null);
    setInspectedContent(null);
    setInspectLoading(false);
    setInspectError(null);
    if (selection.kind !== "skill" || !selection.item.installableViaGithub) {
      setSkillPreview(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setError(null);
    void backend
      .customizationsPreviewSkillsSh({
        repo: selection.item.source,
        skillId: selection.item.skillId,
        scope: targetScope,
      })
      .then((preview) => {
        if (!cancelled) setSkillPreview(preview);
      })
      .catch((err) => {
        if (!cancelled) setError(displayMessage(err));
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selection, targetScope]);
  const activeTransport =
    sortedTransports.find((t) => t.id === transportId) ?? sortedTransports[0] ?? null;

  const existingMcp = useMemo(() => {
    if (selection.kind !== "mcp" || !status) return null;
    const scopeKey = targetScope.kind === "user" ? "user" : "project";
    return (
      status.mcpServers.servers.find((s) => s.name === serverKey && s.scope === scopeKey) ?? null
    );
  }, [selection, status, serverKey, targetScope]);

  const installedPlugin = useMemo(() => {
    if (selection.kind !== "plugin" || !status) return null;
    return status.installedPlugins.find((p) => p.id === selection.item.id) ?? null;
  }, [selection, status]);

  const projectCwd = targetScope.kind === "project" ? targetScope.projectCwd : null;

  const installMcp = async () => {
    if (selection.kind !== "mcp" || !activeTransport) return;
    setBusy(true);
    setError(null);
    try {
      const headers: Record<string, string> = {};
      const env: Record<string, string> = {};
      for (const field of activeTransport.fields) {
        const val = fieldValues[field.name] ?? "";
        if (!val) continue;
        if (field.kind === "header") headers[field.name] = val;
        else env[field.name] = val;
      }
      await backend.customizationsInstallMcp({
        projectCwd,
        scope: targetScope,
        name: serverKey.trim(),
        transport: activeTransport.transport,
        url: activeTransport.url,
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        command: activeTransport.command,
        args: activeTransport.args,
        env: Object.keys(env).length > 0 ? env : undefined,
        overwrite: existingMcp !== null ? overwriteMcp : undefined,
      });
      onMutated({
        kind: "mcp",
        needsRestart: false,
        summary: `Added MCP server ${serverKey.trim()}`,
      });
      onClose();
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const removeMcp = async () => {
    if (selection.kind !== "mcp") return;
    setBusy(true);
    setError(null);
    try {
      await backend.customizationsRemoveMcp({
        projectCwd,
        scope: targetScope,
        name: serverKey.trim(),
      });
      onMutated({
        kind: "mcp",
        needsRestart: false,
        summary: `Removed MCP server ${serverKey.trim()}`,
      });
      onClose();
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const runPlugin = async (
    action: "install" | "uninstall" | "enable" | "disable" | "upgrade",
    dryRun = false,
  ) => {
    if (selection.kind !== "plugin") return;
    setBusy(true);
    setError(null);
    try {
      const res = await backend.customizationsPluginAction({
        action,
        pluginId: selection.item.id,
        scope: targetScope,
        dryRun,
        projectCwd,
      });
      setOutput(res.output || null);
      if (!res.ok) {
        setError(res.output || `Plugin ${action} failed`);
      } else if (!dryRun) {
        onMutated({
          kind: "plugin",
          needsRestart: res.needsRestart === true,
          summary: `${ACTION_PAST_TENSE[action]} plugin ${selection.item.displayName}`,
        });
      }
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const installSkillsSh = async () => {
    if (selection.kind !== "skill" || !skillPreview) return;
    setBusy(true);
    setError(null);
    const isUpdate =
      skillPreview.ownedByOmpUi &&
      skillPreview.installedOrigin !== null &&
      skillPreview.installedOrigin.commit !== skillPreview.commit;
    try {
      await backend.customizationsInstallSkillsSh({
        repo: selection.item.source,
        skillId: selection.item.skillId,
        commit: skillPreview.commit,
        scope: targetScope,
        overwrite: skillPreview.alreadyExists ? overwriteSkill : undefined,
      });
      onMutated({
        kind: "skill",
        needsRestart: true,
        summary: `${isUpdate ? "Updated" : "Installed"} skill ${selection.item.name}`,
      });
      onClose();
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const removeSkillsSh = async () => {
    if (selection.kind !== "skill") return;
    setBusy(true);
    setError(null);
    try {
      await backend.customizationsRemoveLocalSkill({
        skillId: selection.item.skillId,
        scope: targetScope,
      });
      onMutated({
        kind: "skill",
        needsRestart: true,
        summary: `Removed skill ${selection.item.name}`,
      });
      onClose();
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const inspectSkillFile = (file: SkillsShInstallPreviewFile) => {
    if (selection.kind !== "skill" || !skillPreview) return;
    if (inspectedFile?.relPath === file.relPath && !inspectError) {
      inspectReqIdRef.current += 1;
      setInspectedFile(null);
      setInspectedContent(null);
      setInspectLoading(false);
      setInspectError(null);
      return;
    }
    const reqId = inspectReqIdRef.current + 1;
    inspectReqIdRef.current = reqId;
    setInspectedFile(file);
    setInspectedContent(null);
    setInspectError(null);
    setInspectLoading(true);
    void backend
      .customizationsReadSkillsShFile({
        repo: skillPreview.repo,
        commit: skillPreview.commit,
        rootPath: skillPreview.rootPath,
        relPath: file.relPath,
        expectedSha: file.sha,
      })
      .then((content) => {
        if (inspectReqIdRef.current !== reqId) return;
        setInspectedContent(content);
      })
      .catch((err) => {
        if (inspectReqIdRef.current !== reqId) return;
        setInspectError(displayMessage(err));
      })
      .finally(() => {
        if (inspectReqIdRef.current === reqId) setInspectLoading(false);
      });
  };
  const runSkillshare = async (action: "install" | "update" | "uninstall") => {
    if (selection.kind !== "skillshare") return;
    setBusy(true);
    setError(null);
    try {
      const res = await backend.customizationsSkillshareAction({
        action,
        spec: selection.item.id,
        allowScripts: allowScriptsConfirmed || undefined,
        scope: targetScope,
        projectCwd,
      });
      setOutput(res.output || null);
      if (res.requiresAllowScripts) {
        setNeedsAllowScripts(true);
      } else if (!res.ok) {
        setError(res.output || `Skillshare ${action} failed`);
      } else {
        onMutated({
          kind: "skill",
          needsRestart: true,
          summary: `${ACTION_PAST_TENSE[action]} skill ${selection.item.name}`,
        });
      }
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const title =
    selection.kind === "mcp"
      ? selection.item.title
      : selection.kind === "plugin"
        ? selection.item.displayName
        : selection.item.name;

  const provenanceLabel =
    selection.kind === "plugin"
      ? selection.item.marketplace === OFFICIAL_ANTHROPIC_MARKETPLACE_NAME
        ? "First-party"
        : selection.item.bundledKind !== null
          ? "Bundled"
          : "Vendor Git"
      : null;

  const monogramSeed =
    selection.kind === "mcp"
      ? deriveMcpOwner(selection.item)
      : selection.kind === "plugin"
        ? `${selection.item.marketplace}:${selection.item.author ?? selection.item.name}`
        : selection.kind === "skill"
          ? deriveSkillOwner(selection.item)
          : selection.item.author ?? selection.item.id;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex justify-end bg-void/60"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={cn(
          "flex h-full w-full flex-col border-l border-line bg-surface shadow-2xl",
          selection.kind === "skill" ? "max-w-xl" : "max-w-lg",
        )}
      >
        <header className="flex items-start justify-between gap-3 border-b border-line bg-void px-4 py-3.5">
          <div className="flex min-w-0 items-start gap-3">
            <PublisherMonogram label={title} seed={monogramSeed} size="md" className="mt-0.5" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate font-display text-base font-semibold tracking-tight text-ink">
                  {title}
                </h2>
                {provenanceLabel && <Chip tone="iris">{provenanceLabel}</Chip>}
                {selection.kind === "skill" && selection.item.isOfficial && (
                  <Chip tone="iris">Official</Chip>
                )}
              </div>
              {selection.kind === "mcp" && (
                <p className="truncate font-mono text-xs text-ink-dim">
                  {formatMcpSubtitle(selection.item)}
                </p>
              )}
              {selection.kind === "plugin" && (
                <p className="truncate font-mono text-xs text-ink-dim">{selection.item.id}</p>
              )}
              {selection.kind === "skill" && (
                <p className="truncate font-mono text-xs text-ink-dim">{selection.item.source}</p>
              )}
              {selection.kind === "skillshare" && selection.item.author && (
                <p className="truncate font-mono text-xs text-ink-dim">{selection.item.author}</p>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {selection.kind === "mcp" && (
                  <>
                    <StarCount stars={selection.item.stars} />
                    {selection.item.language && (
                      <Chip tone="neutral">{selection.item.language}</Chip>
                    )}
                    {selection.item.license && (
                      <Chip tone="neutral">{selection.item.license}</Chip>
                    )}
                    {selection.item.version && (
                      <Chip tone="neutral" mono>
                        {`v${selection.item.version}`}
                      </Chip>
                    )}
                  </>
                )}
                {selection.kind === "plugin" && (
                  <>
                    {selection.item.category && (
                      <Chip tone="neutral">{selection.item.category}</Chip>
                    )}
                    {selection.item.hasLsp && <Chip tone="neutral">LSP</Chip>}
                    {selection.item.version && (
                      <Chip tone="neutral" mono>
                        {selection.item.version}
                      </Chip>
                    )}
                  </>
                )}
                {selection.kind === "skill" && (
                  <>
                    <span className="font-mono text-xs tabular-nums text-ink-mid">
                      {`${formatCompactCount(selection.item.installs)} installs`}
                    </span>
                    {skillPreview?.ownedByOmpUi && skillPreview.installedOrigin ? (
                      skillPreview.installedOrigin.commit === skillPreview.commit ? (
                        <Chip tone="signal">Installed</Chip>
                      ) : (
                        <Chip tone="copper">Update available</Chip>
                      )
                    ) : skillPreview?.alreadyExists ? (
                      <Chip tone="neutral">Local directory</Chip>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </div>
          <IconButton label="Close details" onClick={onClose}>
            <IconClose />
          </IconButton>
        </header>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
          {error && (
            <Panel className="border-rose/40 bg-rose-wash/25 p-3 text-xs text-rose">
              {error}
            </Panel>
          )}

          {selection.kind !== "skill" && (
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="drawer-scope-select" className="text-xs font-medium text-ink-mid">
                Install scope
              </label>
              <select
                id="drawer-scope-select"
                title={targetScope.kind === "project" ? targetScope.projectCwd : "Global (user)"}
                value={targetScope.kind === "user" ? "__user__" : targetScope.projectCwd}
                onChange={(e) => {
                  const v = e.target.value;
                  setTargetScope(
                    v === "__user__" ? { kind: "user" } : { kind: "project", projectCwd: v },
                  );
                }}
                className="h-7 max-w-56 rounded-md border border-line bg-raised px-2 text-xs text-ink focus:border-line-strong focus:outline-none"
              >
                <option value="__user__">Global (user)</option>
                {projects.map((p) => (
                  <option key={p} value={p} title={p}>
                    {shortProjectName(p)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {selection.kind === "mcp" && (
            <>
              <p className="text-xs leading-relaxed text-ink-dim">{selection.item.description}</p>

              {sortedTransports.length === 0 ? (
                <Panel className="p-3 text-xs text-ink-dim">
                  {selection.item.unsupportedPackageNote ||
                    "No runnable transport is published for this server."}
                </Panel>
              ) : (
                <>
                  <fieldset className="flex flex-col gap-1.5">
                    <legend className="mb-1 text-xs font-medium text-ink-mid">Transport</legend>
                    {sortedTransports.map((t) => (
                      <label
                        key={t.id}
                        className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-line bg-raised px-3 py-2 text-xs text-ink transition-colors hover:border-line-strong hover:bg-overlay"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="mcp-transport"
                            checked={activeTransport?.id === t.id}
                            onChange={() => setTransportId(t.id)}
                          />
                          <span>{t.label}</span>
                        </span>
                        <Chip tone="neutral">{t.badge}</Chip>
                      </label>
                    ))}
                  </fieldset>

                  <div className="flex flex-col gap-1">
                    <label htmlFor="mcp-server-key" className="text-xs font-medium text-ink-mid">
                      Server key
                    </label>
                    <input
                      id="mcp-server-key"
                      type="text"
                      value={serverKey}
                      onChange={(e) => setServerKey(e.target.value)}
                      className="h-8 rounded-md border border-line bg-raised px-2.5 font-mono text-xs text-ink focus:border-line-strong focus:outline-none"
                    />
                  </div>

                  {activeTransport && activeTransport.fields.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {activeTransport.fields.map((field) => (
                        <div key={field.name} className="flex flex-col gap-1">
                          <label
                            htmlFor={`mcp-field-${field.name}`}
                            className="text-xs font-medium text-ink-mid"
                          >
                            {field.name}
                            {field.required ? " *" : ""}
                          </label>
                          <input
                            id={`mcp-field-${field.name}`}
                            type={field.isSecret ? "password" : "text"}
                            value={fieldValues[field.name] ?? ""}
                            onChange={(e) =>
                              setFieldValues((prev) => ({
                                ...prev,
                                [field.name]: e.target.value,
                              }))
                            }
                            placeholder={field.description ?? field.name}
                            className="h-8 rounded-md border border-line bg-raised px-2.5 font-mono text-xs text-ink placeholder:text-ink-faint focus:border-line-strong focus:outline-none"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTransport?.oauthLikely && (
                    <Panel className="border-copper/40 bg-copper-wash/20 p-3 text-xs text-ink">
                      This remote server likely uses OAuth. After adding it, run{" "}
                      <code className="font-mono">/mcp reauth</code> in a live session to sign in.
                    </Panel>
                  )}

                  {existingMcp && (
                    <label className="flex items-center gap-2 rounded-md border border-copper/40 bg-copper-wash/20 p-2.5 text-xs text-ink">
                      <input
                        type="checkbox"
                        checked={overwriteMcp}
                        onChange={(e) => setOverwriteMcp(e.target.checked)}
                      />
                      <span>{`Overwrite existing "${serverKey}" server in this scope`}</span>
                    </label>
                  )}

                  {activeTransport && (
                    <div className="flex flex-col gap-1">
                      <span className="text-xs font-medium text-ink-mid">
                        Configuration preview
                      </span>
                      <pre className="max-h-40 overflow-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-xs text-ink-dim">
                        {buildRedactedMcpPreview(serverKey, activeTransport, fieldValues)}
                      </pre>
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-2">
                    <Button
                      variant="solid"
                      tone="signal"
                      disabled={
                        busy ||
                        !serverKey.trim() ||
                        (existingMcp !== null && !overwriteMcp)
                      }
                      onClick={() => void installMcp()}
                    >
                      Add MCP server
                    </Button>
                    {existingMcp && existingMcp.source === "native" && (
                      <Button tone="rose" disabled={busy} onClick={() => void removeMcp()}>
                        Remove
                      </Button>
                    )}
                  </div>
                </>
              )}
            </>
          )}

          {selection.kind === "plugin" && (
            <>
              <p className="text-xs leading-relaxed text-ink-dim">{selection.item.description}</p>
              <pre className="overflow-x-auto rounded-md border border-line bg-sunken p-2.5 font-mono text-xs text-ink-dim">
                {`omp plugin install ${selection.item.id}`}
              </pre>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void runPlugin("install", true)}
                >
                  Preview dry-run
                </Button>
                {installedPlugin ? (
                  <>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runPlugin(installedPlugin.enabled ? "disable" : "enable")
                      }
                    >
                      {installedPlugin.enabled ? "Disable" : "Enable"}
                    </Button>
                    <Button
                      size="sm"
                      tone="copper"
                      disabled={busy}
                      onClick={() => void runPlugin("upgrade")}
                    >
                      Upgrade
                    </Button>
                    <Button
                      size="sm"
                      tone="rose"
                      disabled={busy}
                      onClick={() => void runPlugin("uninstall")}
                    >
                      Uninstall
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="solid"
                    tone="signal"
                    size="sm"
                    disabled={busy}
                    onClick={() => void runPlugin("install", false)}
                  >
                    Install
                  </Button>
                )}
              </div>

              {output && (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-sunken p-2.5 font-mono text-xs text-ink-dim">
                  {output}
                </pre>
              )}
            </>
          )}

          {selection.kind === "skill" && (() => {
            const item = selection.item;
            const fm = skillPreview?.frontmatter ?? null;
            const description = fm?.description ?? "";
            const descriptionLong = description.length > SKILL_DESCRIPTION_CLAMP_CHARS;
            const shownDescription =
              descriptionLong && !descExpanded
                ? `${description.slice(0, SKILL_DESCRIPTION_CLAMP_CHARS).trimEnd()}…`
                : description;
            const githubUrl = skillPreview
              ? `https://github.com/${skillPreview.repo}/tree/${skillPreview.commit}/${encodeRepoPath(skillPreview.rootPath)}`
              : item.installableViaGithub
                ? `https://github.com/${item.source}`
                : null;
            const skillsShUrl = isSafeSkillsShUrlParts(item.source, item.skillId)
              ? `https://skills.sh/${item.source}/${item.skillId}`
              : null;
            const trend = summarizeWeeklyTrend(item.weeklyInstalls);
            const origin = skillPreview?.ownedByOmpUi ? skillPreview.installedOrigin : null;
            const isUpToDate = origin !== null && origin.commit === skillPreview?.commit;
            const hasUpdate = origin !== null && origin.commit !== skillPreview?.commit;
            const differentRepoInstalled =
              origin !== null &&
              skillPreview !== null &&
              origin.repo.toLowerCase() !== skillPreview.repo.toLowerCase();
            const hasMetaChips = Boolean(
              fm && (fm.license || fm.version || fm.author || fm.compatibility),
            );

            return (
              <>
                {/* 1. Description & Frontmatter Metadata */}
                {description.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs leading-relaxed text-ink-dim">{shownDescription}</p>
                    {descriptionLong && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setDescExpanded((prev) => !prev)}
                          className="text-xs font-medium text-ink-mid underline decoration-line-strong underline-offset-2 hover:text-ink"
                        >
                          {descExpanded ? "Show less" : "Show more"}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {skillPreview?.skillMarkdownError && (
                  <Panel className="p-2.5 text-xs text-ink-dim">
                    {`SKILL.md preview unavailable: ${skillPreview.skillMarkdownError}`}
                  </Panel>
                )}

                {hasMetaChips && fm && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {fm.license && <Chip tone="neutral">{fm.license}</Chip>}
                    {fm.version && (
                      <Chip tone="neutral" mono>
                        {fm.version.startsWith("v") ? fm.version : `v${fm.version}`}
                      </Chip>
                    )}
                    {fm.author && <Chip tone="neutral">{fm.author}</Chip>}
                    {fm.compatibility && <Chip tone="neutral">{fm.compatibility}</Chip>}
                  </div>
                )}

                {fm && fm.allowedTools.length > 0 && (
                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-ink-mid">Allowed tools</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {fm.allowedTools.map((tool) => (
                        <Chip key={tool} tone="neutral" mono>
                          {tool}
                        </Chip>
                      ))}
                    </div>
                  </div>
                )}

                {/* 2. External links & Install scope */}
                <div className="flex flex-col gap-2.5">
                  {(githubUrl || skillsShUrl) && (
                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      {githubUrl && (
                        <OpenExternalLink href={githubUrl}>View on GitHub</OpenExternalLink>
                      )}
                      {skillsShUrl && (
                        <OpenExternalLink href={skillsShUrl}>View on skills.sh</OpenExternalLink>
                      )}
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="drawer-scope-select"
                      className="text-xs font-medium text-ink-mid"
                    >
                      Install scope
                    </label>
                    <select
                      id="drawer-scope-select"
                      title={
                        targetScope.kind === "project" ? targetScope.projectCwd : "Global (user)"
                      }
                      value={targetScope.kind === "user" ? "__user__" : targetScope.projectCwd}
                      onChange={(e) => {
                        const v = e.target.value;
                        setTargetScope(
                          v === "__user__"
                            ? { kind: "user" }
                            : { kind: "project", projectCwd: v },
                        );
                      }}
                      className="h-7 max-w-56 rounded-md border border-line bg-raised px-2 text-xs text-ink focus:border-line-strong focus:outline-none"
                    >
                      <option value="__user__">Global (user)</option>
                      {projects.map((p) => (
                        <option key={p} value={p} title={p}>
                          {shortProjectName(p)}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* 3. 8-week install trend */}
                {trend && (
                  <Panel className="flex items-center justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink">8-week install trend</p>
                      <div className="mt-0.5 flex flex-wrap items-baseline gap-2 font-mono text-xs tabular-nums">
                        <span className="text-ink">
                          {`${formatCompactCount(trend.latestWeek)} / wk`}
                        </span>
                        {trend.deltaPct !== null && (
                          <span
                            className={
                              trend.deltaPct > 0 ? "text-signal" : "text-ink-faint"
                            }
                          >
                            {`${trend.deltaPct > 0 ? "+" : ""}${trend.deltaPct}%`}
                          </span>
                        )}
                        <span className="text-ink-dim">
                          {`${item.installs.toLocaleString("en-US")} total`}
                        </span>
                      </div>
                    </div>
                    <SkillSparkline
                      values={item.weeklyInstalls}
                      width={92}
                      height={24}
                      showTooltip
                    />
                  </Panel>
                )}

                {!item.installableViaGithub ? (
                  <Panel className="p-3 text-xs text-ink-dim">
                    This entry is hosted outside GitHub and cannot be installed directly from here.
                  </Panel>
                ) : previewLoading ? (
                  <Panel className="p-3 text-xs text-ink-dim">Loading skill preview…</Panel>
                ) : skillPreview ? (
                  <>
                    {/* 4. Overview / SKILL.md */}
                    {skillPreview.skillMarkdown !== null && skillPreview.skillMarkdown.length > 0 && (
                      <Panel className="flex shrink-0 flex-col overflow-hidden">
                        <div className="flex items-center justify-between gap-2 border-b border-line bg-void/60 px-3 py-2">
                          <span className="font-mono text-xs font-medium text-ink">SKILL.md</span>
                          <div className="flex items-center gap-1.5">
                            {skillDocOpen && (
                              <div className="inline-flex overflow-hidden rounded border border-line bg-raised text-[11px]">
                                <button
                                  type="button"
                                  aria-pressed={skillDocMode === "rendered"}
                                  onClick={() => setSkillDocMode("rendered")}
                                  className={cn(
                                    "px-2 py-0.5 transition-colors",
                                    skillDocMode === "rendered"
                                      ? "bg-overlay font-medium text-ink"
                                      : "text-ink-dim hover:text-ink",
                                  )}
                                >
                                  Rendered
                                </button>
                                <button
                                  type="button"
                                  aria-pressed={skillDocMode === "raw"}
                                  onClick={() => setSkillDocMode("raw")}
                                  className={cn(
                                    "border-l border-line px-2 py-0.5 transition-colors",
                                    skillDocMode === "raw"
                                      ? "bg-overlay font-medium text-ink"
                                      : "text-ink-dim hover:text-ink",
                                  )}
                                >
                                  Raw
                                </button>
                              </div>
                            )}
                            <button
                              type="button"
                              aria-expanded={skillDocOpen}
                              onClick={() => setSkillDocOpen((open) => !open)}
                              className="rounded border border-line bg-raised px-2 py-0.5 text-[11px] font-medium text-ink-mid hover:border-line-strong hover:text-ink"
                            >
                              {skillDocOpen ? "Collapse" : "Expand"}
                            </button>
                          </div>
                        </div>
                        {skillDocOpen && (
                          <div className="max-h-72 overflow-y-auto p-3">
                            {skillDocMode === "rendered" ? (
                              <Markdown
                                text={skillPreview.skillMarkdown}
                                allowHtmlPlan={false}
                                compact
                              />
                            ) : (
                              <pre className="whitespace-pre-wrap break-words font-mono text-xs text-ink-dim">
                                {skillPreview.skillMarkdown}
                              </pre>
                            )}
                            {skillPreview.skillMarkdownTruncated && (
                              <p className="mt-2 border-t border-line pt-2 text-xs text-ink-dim">
                                Truncated for preview.{" "}
                                <OpenExternalLink
                                  href={`https://github.com/${skillPreview.repo}/blob/${skillPreview.commit}/${encodeRepoPath(`${skillPreview.rootPath}/SKILL.md`)}`}
                                >
                                  View full SKILL.md on GitHub
                                </OpenExternalLink>
                              </p>
                            )}
                          </div>
                        )}
                      </Panel>
                    )}

                    {/* 5. Repository & Install State */}
                    <Panel className="flex flex-col gap-1.5 p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ink-dim">Resolved commit</span>
                        <OpenExternalLink
                          href={`https://github.com/${skillPreview.repo}/commit/${skillPreview.commit}`}
                        >
                          <span className="font-mono">{skillPreview.commit.slice(0, 12)}</span>
                        </OpenExternalLink>
                      </div>
                      {origin && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ink-dim">Installed commit</span>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <span className="font-mono text-ink">
                              {origin.commit.slice(0, 12)}
                            </span>
                            {isUpToDate ? (
                              <Chip tone="signal">Up to date</Chip>
                            ) : (
                              <Chip tone="copper">Update available</Chip>
                            )}
                            <span className="text-ink-faint">
                              {formatInstalledDate(origin.installedAt)}
                            </span>
                          </div>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ink-dim">Path</span>
                        <span
                          className="truncate font-mono text-ink"
                          title={skillPreview.rootPath}
                        >
                          {skillPreview.rootPath}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-ink-dim">Total size</span>
                        <span className="font-mono text-ink">
                          {formatByteSize(skillPreview.totalBytes)}
                        </span>
                      </div>
                    </Panel>

                    {differentRepoInstalled && origin && (
                      <Panel className="border-copper/40 bg-copper-wash/20 p-3 text-xs text-copper">
                        {`Installed from ${origin.repo}; installing will replace it.`}
                      </Panel>
                    )}

                    {/* 6. Script warning & Interactive Files (N) */}
                    {skillPreview.hasScripts && (
                      <Panel className="border-copper/40 bg-copper-wash/20 p-3 text-xs text-copper">
                        {"This skill includes executable script files. Click any file below to inspect it before installing."}
                      </Panel>
                    )}

                    <div className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-ink-mid">
                        {`Files (${skillPreview.files.length})`}
                      </span>
                      <Panel className="max-h-44 divide-y divide-line overflow-y-auto">
                        {skillPreview.files.map((f) => {
                          const selected = inspectedFile?.relPath === f.relPath;
                          return (
                            <button
                              key={f.relPath}
                              type="button"
                              aria-pressed={selected}
                              onClick={() => inspectSkillFile(f)}
                              className={cn(
                                "flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left font-mono text-xs transition-colors",
                                selected
                                  ? "bg-overlay text-ink"
                                  : "text-ink hover:bg-hover",
                              )}
                            >
                              <span className="truncate">{f.relPath}</span>
                              <span className="flex shrink-0 items-center gap-1.5 text-ink-faint">
                                {f.isScript && <Chip tone="copper">Script</Chip>}
                                <span className="tabular-nums">{formatByteSize(f.size)}</span>
                              </span>
                            </button>
                          );
                        })}
                      </Panel>

                      {inspectedFile && (
                        <Panel className="flex shrink-0 flex-col overflow-hidden">
                          <div className="flex items-center justify-between gap-2 border-b border-line bg-void/60 px-2.5 py-1.5">
                            <div className="flex min-w-0 items-center gap-2 font-mono text-xs">
                              <span className="truncate font-medium text-ink">
                                {inspectedFile.relPath}
                              </span>
                              <span className="shrink-0 text-ink-faint">
                                {formatByteSize(inspectedFile.size)}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {inspectedContent &&
                                !inspectedContent.isBinary &&
                                inspectedContent.text !== null && (
                                  <CopyButton text={inspectedContent.text} />
                                )}
                              <IconButton
                                label="Close file preview"
                                onClick={() => {
                                  inspectReqIdRef.current += 1;
                                  setInspectedFile(null);
                                  setInspectedContent(null);
                                  setInspectLoading(false);
                                  setInspectError(null);
                                }}
                              >
                                <IconClose />
                              </IconButton>
                            </div>
                          </div>
                          <div className="max-h-64 overflow-auto p-2.5">
                            {inspectLoading ? (
                              <p className="text-xs text-ink-dim">Loading file…</p>
                            ) : inspectError ? (
                              <p className="text-xs text-rose">{inspectError}</p>
                            ) : inspectedContent?.isBinary ? (
                              <p className="text-xs text-ink-dim">
                                Binary file — cannot preview inline.{" "}
                                <OpenExternalLink
                                  href={`https://github.com/${skillPreview.repo}/blob/${skillPreview.commit}/${encodeRepoPath(`${skillPreview.rootPath}/${inspectedFile.relPath}`)}`}
                                >
                                  View on GitHub
                                </OpenExternalLink>
                              </p>
                            ) : inspectedContent?.text !== null &&
                              inspectedContent !== null ? (
                              <>
                                <pre className="whitespace-pre font-mono text-xs text-ink-dim">
                                  {inspectedContent.text}
                                </pre>
                                {inspectedContent.truncated && (
                                  <p className="mt-2 border-t border-line pt-2 text-xs text-ink-dim">
                                    Truncated for preview.{" "}
                                    <OpenExternalLink
                                      href={`https://github.com/${skillPreview.repo}/blob/${skillPreview.commit}/${encodeRepoPath(`${skillPreview.rootPath}/${inspectedFile.relPath}`)}`}
                                    >
                                      View full file on GitHub
                                    </OpenExternalLink>
                                  </p>
                                )}
                              </>
                            ) : null}
                          </div>
                        </Panel>
                      )}
                    </div>

                    {skillPreview.alreadyExists && !skillPreview.ownedByOmpUi && (
                      <label className="flex items-center gap-2 rounded-md border border-copper/40 bg-copper-wash/20 p-2.5 text-xs text-ink">
                        <input
                          type="checkbox"
                          checked={overwriteSkill}
                          onChange={(e) => setOverwriteSkill(e.target.checked)}
                        />
                        <span>Overwrite existing local skill directory</span>
                      </label>
                    )}

                    {/* 7. Primary Action Button */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        variant={isUpToDate && !differentRepoInstalled ? "outline" : "solid"}
                        tone="signal"
                        disabled={
                          busy ||
                          (skillPreview.alreadyExists &&
                            !skillPreview.ownedByOmpUi &&
                            !overwriteSkill)
                        }
                        onClick={() => void installSkillsSh()}
                      >
                        {hasUpdate
                          ? "Update skill"
                          : isUpToDate && !differentRepoInstalled
                            ? "Reinstall skill"
                            : "Install skill"}
                      </Button>
                      {skillPreview.ownedByOmpUi && (
                        <Button
                          tone="rose"
                          disabled={busy}
                          onClick={() => void removeSkillsSh()}
                        >
                          Remove
                        </Button>
                      )}
                    </div>
                  </>
                ) : null}
              </>
            );
          })()}

          {selection.kind === "skillshare" && (
            <>
              <p className="text-xs leading-relaxed text-ink-dim">{selection.item.description}</p>
              {needsAllowScripts && (
                <label className="flex items-center gap-2 rounded-md border border-copper/40 bg-copper-wash/20 p-2.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={allowScriptsConfirmed}
                    onChange={(e) => setAllowScriptsConfirmed(e.target.checked)}
                  />
                  <span>Allow scripts for this Skillshare package</span>
                </label>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="solid"
                  tone="signal"
                  size="sm"
                  disabled={busy || (needsAllowScripts && !allowScriptsConfirmed)}
                  onClick={() => void runSkillshare("install")}
                >
                  Install
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void runSkillshare("update")}
                >
                  Update
                </Button>
                <Button
                  size="sm"
                  tone="rose"
                  disabled={busy}
                  onClick={() => void runSkillshare("uninstall")}
                >
                  Uninstall
                </Button>
              </div>
              {output && (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-sunken p-2.5 font-mono text-xs text-ink-dim">
                  {output}
                </pre>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
