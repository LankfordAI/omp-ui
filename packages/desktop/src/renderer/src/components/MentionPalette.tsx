import { Fragment, useEffect, useImperativeHandle, useMemo, useRef, type KeyboardEvent, type Ref } from "react";
import { MAX_PROJECT_FILES } from "@omp-ui/core/project-files-limit";
import { cn } from "../lib/cn";
import { fuzzyMatch, highlightRuns } from "../lib/fuzzy";
import {
  deriveDirs,
  forgeItemKey,
  forgeMentionUri,
  parseIntegrationQuery,
  type ForgeMentionItem,
  type IntegrationMention,
} from "../lib/mentions";
import { Chip, Label } from "./ui";
import { PaletteList, usePaletteNav } from "./palette";
import type { ArtifactRecord } from "@omp-ui/core/artifacts";
import type { AgentRef } from "@omp-ui/core/agents/types";
import type { MentionablePerson } from "@omp-ui/core/native-share";
import type { AgentAddress } from "./agents/AgentRecipientScope";
import { AgentMark } from "./agents/AgentMark";

/**
 * Inline file picker above the composer, opened by an `@`-word at the caret —
 * SlashPalette's machinery pointed at the project file listing instead of the
 * command set. Same split: the palette owns filtering and the selection
 * cursor, and the composer forwards its keydown through
 * `handleKey`, so focus never leaves the input. Sessions this one may
 * reference (issue #984) lead the list under their own label.
 */

export interface MentionPaletteHandle {
  /** Consumes navigation keys. Returns true when the palette handled the key. */
  handleKey(e: KeyboardEvent): boolean;
}

/** Rows shown at most, ranked or not — a picker, not a file manager. */
const MAX_ROWS = 50;
/** The cap as the footer displays it: "10 000". */
const CAP_LABEL = String(MAX_PROJECT_FILES).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** A referenceable session row: its tab and display title. */
export interface MentionSession {
  tabId: string;
  title: string;
}

/** A canvas the agent can open: You + agent or shared, whichever it has access to. */
export interface MentionCanvas {
  id: string;
  name: string;
  number: number;
}

const NO_SESSIONS: readonly MentionSession[] = [];
const NO_AGENTS: readonly AgentAddress[] = [];
const NO_ARTIFACTS: readonly ArtifactRecord[] = [];
const NO_CANVASES: readonly MentionCanvas[] = [];
const NO_INTEGRATIONS: readonly IntegrationMention[] = [];
const NO_PEOPLE: readonly MentionablePerson[] = [];
const NO_FORGE_ITEMS: readonly ForgeMentionItem[] = [];
/** Session rows shown at most above the files. */
const MAX_SESSION_ROWS = 8;
/** Integration rows shown at most in locked `@int:` mode. */
const MAX_INTEGRATION_ROWS = 25;
/** Forge rows shown at most after ranked local sources. */
const MAX_FORGE_ROWS = 6;

type Row =
  | {
      kind: "person";
      person: MentionablePerson;
      path: string;
      detail: string;
      isDir: false;
      hits: number[];
      score: number;
    }
  | {
      kind: "agent";
      address: AgentAddress;
      path: string;
      isDir: false;
      hits: number[];
      score: number;
    }
  | {
      kind: "file";
      /** Project-relative path; dirs carry a trailing "/". */
      path: string;
      isDir: boolean;
      /** Indices of `path` the query consumed, for emphasis. */
      hits: number[];
      score?: number;
    }
  | {
      kind: "session" | "artifact" | "canvas";
      tabId: string;
      /** The session title, displayed and matched like a path. */
      path: string;
      isDir: false;
      hits: number[];
      score?: number;
    }
  | {
      kind: "integration";
      integration: IntegrationMention;
      /** Display title, highlighted against the query. */
      path: string;
      detail: string;
      badge: string;
      isDir: false;
      hits: number[];
      score: number;
    }
  | {
      kind: "namespace";
      prefix: string;
      path: string;
      detail: string;
      isDir: false;
      hits: number[];
      score: number;
    }
  | {
      kind: "forge";
      item: ForgeMentionItem;
      path: string;
      isDir: false;
      hits: number[];
      score?: number;
    };

function rowKey(row: Row): string {
  if (row.kind === "person") return `person:${row.person.id}`;
  if (row.kind === "agent") return `agent:${row.address.ref.hostId}:${row.address.ref.agentId}`;
  if (row.kind === "file") return `file:${row.path}`;
  if (row.kind === "integration") return `integration:${row.integration.id}`;
  if (row.kind === "namespace") return `namespace:${row.prefix}`;
  if (row.kind === "forge") return `forge:${forgeItemKey(row.item)}`;
  return `${row.kind}:${row.tabId}`;
}

function forgeKindLabel(kind: ForgeMentionItem["kind"]): string {
  if (kind === "pr") return "PR";
  if (kind === "mr") return "MR";
  return "Issue";
}

/** Word-start match inside `text` for lowercase `needle`, returning start index or -1. */
function wordStartIndex(text: string, needleLower: string): number {
  const lower = text.toLowerCase();
  let at = lower.indexOf(needleLower);
  while (at !== -1) {
    if (at === 0 || /[\s\-_/:.]/.test(lower[at - 1]!)) return at;
    at = lower.indexOf(needleLower, at + 1);
  }
  return -1;
}

function spanHits(start: number, length: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < length; i++) out.push(start + i);
  return out;
}

/**
 * Ranks an integration row against `needle`.
 * In unlocked mode (`strict = true`), only exact, prefix, or word-start hits
 * on `label`/`key` or exact/prefix hits on `server` match so file queries
 * never accumulate fuzzy integration noise.
 */
function rankIntegration(
  item: IntegrationMention,
  needle: string,
  strict: boolean,
): { score: number; hits: number[] } | null {
  const q = needle.toLowerCase();
  const labelLower = item.label.toLowerCase();
  const keyLower = item.key.toLowerCase();
  const serverLower = item.server?.toLowerCase() ?? "";

  if (labelLower === q || keyLower === q) {
    const hits = labelLower === q ? spanHits(0, item.label.length) : (fuzzyMatch(item.label, needle)?.hits ?? []);
    return { score: 4000, hits };
  }
  if (labelLower.startsWith(q)) {
    return { score: 3000 - labelLower.length, hits: spanHits(0, q.length) };
  }
  if (keyLower.startsWith(q)) {
    return { score: 2900 - keyLower.length, hits: fuzzyMatch(item.label, needle)?.hits ?? [] };
  }
  const labelWord = wordStartIndex(item.label, q);
  if (labelWord !== -1) {
    return { score: 2500 - labelWord, hits: spanHits(labelWord, q.length) };
  }
  const keyWord = wordStartIndex(item.key, q);
  if (keyWord !== -1) {
    return { score: 2400 - keyWord, hits: fuzzyMatch(item.label, needle)?.hits ?? [] };
  }
  if (serverLower !== "" && (serverLower === q || serverLower.startsWith(q))) {
    return { score: serverLower === q ? 2200 : 2000 - serverLower.length, hits: [] };
  }
  if (strict) return null;

  const labelSub = labelLower.indexOf(q);
  if (labelSub !== -1) {
    return { score: 1500 - labelSub, hits: spanHits(labelSub, q.length) };
  }
  if (keyLower.includes(q) || (serverLower !== "" && serverLower.includes(q))) {
    return { score: 1200, hits: fuzzyMatch(item.label, needle)?.hits ?? [] };
  }
  const haystack = `${item.label} ${item.key} ${item.detail}`;
  const fuzzy = fuzzyMatch(haystack, needle);
  if (fuzzy !== null) {
    return { score: 500 + fuzzy.score, hits: fuzzyMatch(item.label, needle)?.hits ?? [] };
  }
  return null;
}

function personBadge(person: MentionablePerson): string {
  if (person.kind === "agent") return "Agent";
  if (person.kind === "host") return "Host";
  return person.role === "viewer" ? "Viewer" : "Participant";
}

export function MentionPalette({
  query,
  files,
  truncated,
  sessions = NO_SESSIONS,
  agents = NO_AGENTS,
  people = NO_PEOPLE,
  compact = false,
  onPickAgent,
  onPickPerson,
  artifacts = NO_ARTIFACTS,
  canvases = NO_CANVASES,
  integrations = NO_INTEGRATIONS,
  forgeItems = NO_FORGE_ITEMS,
  forgeError = null,
  onRetryForge,
  onPickArtifact,
  onPickCanvas,
  onPick,
  onPickSession,
  onPickIntegration,
  onPickNamespace,
  onPickForge,
  onClose,
  ref,
}: {
  /** The @-word after the `@`, as typed so far. */
  query: string;
  /** Project-relative file listing (backend.listProjectFiles). */
  files: readonly string[];
  /** The listing hit MAX_PROJECT_FILES — narrowing the query still helps. */
  truncated: boolean;
  /** Sessions this one may reference (issue #984), newest first; listed above the files. */
  sessions?: readonly MentionSession[];
  agents?: readonly AgentAddress[];
  /** People in a shared session (host, connected guests, and `@omp` in People mode). */
  people?: readonly MentionablePerson[];
  compact?: boolean;
  onPickAgent?(ref: AgentRef): void;
  onPickPerson?(person: MentionablePerson): void;
  artifacts?: readonly ArtifactRecord[];
  canvases?: readonly MentionCanvas[];
  /** Integration mentions (eval preludes + live MCP resources, issue #1720). */
  integrations?: readonly IntegrationMention[];
  /** Forge candidates (issues, PRs, MRs) from omp's `get_forge_items` RPC (#2034). */
  forgeItems?: readonly ForgeMentionItem[];
  /** Non-fatal forge fetch error for compact source-level retry. */
  forgeError?: string | null;
  onRetryForge?(): void;
  onPickArtifact?(artifactId: string): void;
  onPickCanvas?(canvasId: string): void;
  onPick(relPath: string): void;
  /** A session row was picked: the composer swaps the @-word for a reference chip. */
  onPickSession?(tabId: string): void;
  /** An integration row was picked: inserts `help://eval/*` or `mcp://*` + space. */
  onPickIntegration?(url: string): void;
  /** The `@int:` namespace shortcut was picked: transitions to locked Integrations mode. */
  onPickNamespace?(prefix: string): void;
  /** A forge row was picked: inserts `issue://<n>`, `pr://<n>`, or `mr://<n>` + space. */
  onPickForge?(item: ForgeMentionItem): void;
  onClose(): void;
  ref?: Ref<MentionPaletteHandle>;
}) {
  const { locked: integrationsLocked, needle: integrationNeedle } = parseIntegrationQuery(query);

  const rows = useMemo(() => {
    if (integrationsLocked) {
      if (integrations.length === 0) return [] as Row[];
      if (integrationNeedle === "") {
        return integrations.slice(0, MAX_INTEGRATION_ROWS).map(
          (integration): Row => ({
            kind: "integration",
            integration,
            path: integration.label,
            detail: integration.detail,
            badge: integration.server ?? "eval",
            isDir: false,
            hits: [],
            score: 0,
          }),
        );
      }
      const matched: Array<{ row: Row; score: number; order: number }> = [];
      integrations.forEach((integration, order) => {
        const ranked = rankIntegration(integration, integrationNeedle, false);
        if (ranked === null) return;
        matched.push({
          row: {
            kind: "integration",
            integration,
            path: integration.label,
            detail: integration.detail,
            badge: integration.server ?? "eval",
            isDir: false,
            hits: ranked.hits,
            score: ranked.score,
          },
          score: ranked.score,
          order,
        });
      });
      matched.sort((a, b) => b.score - a.score || a.order - b.order);
      return matched.slice(0, MAX_INTEGRATION_ROWS).map((m) => m.row);
    }

    const integrationRows: Row[] = [];
    if (query !== "" && integrations.length > 0) {
      const scoredIntegrations: Array<{ row: Row; score: number; order: number }> = [];
      integrations.forEach((integration, order) => {
        const ranked = rankIntegration(integration, query, true);
        if (ranked === null) return;
        scoredIntegrations.push({
          row: {
            kind: "integration",
            integration,
            path: integration.label,
            detail: integration.detail,
            badge: integration.server ?? "eval",
            isDir: false,
            hits: ranked.hits,
            score: ranked.score,
          },
          score: ranked.score,
          order,
        });
      });
      scoredIntegrations.sort((a, b) => b.score - a.score || a.order - b.order);
      for (const entry of scoredIntegrations.slice(0, MAX_INTEGRATION_ROWS)) {
        integrationRows.push(entry.row);
      }
      if ("int".startsWith(query.toLowerCase())) {
        integrationRows.push({
          kind: "namespace",
          prefix: "@int:",
          path: "Integrations",
          detail: "Tag an MCP resource, or bring in computer use or the browser",
          isDir: false,
          hits: spanHits(0, query.length),
          score: 0,
        });
      }
    }

    const personRows: Row[] = [];
    for (const person of people) {
      const hit = query === "" ? { hits: [], score: 0 } : fuzzyMatch(person.displayName, query);
      if (hit !== null) {
        personRows.push({
          kind: "person",
          person,
          path: person.displayName,
          detail: personBadge(person),
          isDir: false,
          hits: hit.hits,
          score: hit.score,
        });
      }
    }
    if (query !== "") personRows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

    const agentRows: Row[] = [];
    for (const address of agents) {
      const hit = query === "" ? { hits: [], score: 0 } : fuzzyMatch(address.name, query);
      if (hit !== null) agentRows.push({ kind: "agent", address, path: address.name, isDir: false, ...hit });
    }
    if (query !== "") agentRows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const sessionRows: Row[] = [];
    for (const session of sessions) {
      if (query === "") {
        sessionRows.push({ kind: "session", tabId: session.tabId, path: session.title, isDir: false, hits: [] });
        continue;
      }
      const hit = fuzzyMatch(session.title, query);
      if (hit !== null)
        sessionRows.push({ kind: "session", tabId: session.tabId, path: session.title, isDir: false, hits: hit.hits, score: hit.score });
    }
    if (query !== "") sessionRows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const artifactRows: Row[] = [];
    for (const artifact of artifacts) {
      const hit = query === "" ? { hits: [] as number[], score: 0 } : fuzzyMatch(artifact.title, query);
      if (hit !== null) artifactRows.push({ kind: "artifact", tabId: artifact.artifactId, path: artifact.title, isDir: false, hits: hit.hits, score: hit.score });
    }
    if (query !== "") artifactRows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const canvasRows: Row[] = [];
    const nameCounts = new Map<string, number>();
    for (const { name } of canvases) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    for (const { id, name, number } of canvases) {
      const display = (nameCounts.get(name) ?? 0) > 1 ? `${name} #${number}` : name;
      const hit = query === "" ? { hits: [] as number[], score: 0 } : fuzzyMatch(display, query);
      if (hit !== null) {
        canvasRows.push({
          kind: "canvas",
          tabId: id,
          path: display,
          isDir: false,
          hits: hit.hits,
          score: hit.score,
        });
      }
    }
    if (query !== "") canvasRows.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const all: Row[] = [
      ...files.map((path) => ({ kind: "file" as const, path, isDir: false, hits: [] as number[] })),
      ...deriveDirs(files).map((path) => ({ kind: "file" as const, path, isDir: true, hits: [] as number[] })),
    ];
    const leading = [
      ...personRows,
      ...integrationRows,
      ...artifactRows.slice(0, MAX_SESSION_ROWS),
      ...canvasRows.slice(0, MAX_SESSION_ROWS),
      ...sessionRows.slice(0, MAX_SESSION_ROWS),
    ];
    const forgeRows: Row[] = [];
    if (forgeItems.length > 0) {
      const seenForge = new Set<string>();
      const trimmedQuery = query.trim();
      for (const item of forgeItems) {
        const key = forgeItemKey(item);
        if (seenForge.has(key)) continue;
        seenForge.add(key);
        const hits = trimmedQuery === "" ? [] : (fuzzyMatch(item.title, trimmedQuery)?.hits ?? []);
        forgeRows.push({
          kind: "forge",
          item,
          path: item.title,
          isDir: false,
          hits,
        });
        if (forgeRows.length >= MAX_FORGE_ROWS) break;
      }
    }

    // An empty query lists in listed order — ranking zeroes would only shuffle.
    if (query === "") return [...leading, ...agentRows.slice(0, MAX_SESSION_ROWS), ...all.slice(0, MAX_ROWS), ...forgeRows];
    const scored: { row: Row; score: number }[] = [];
    for (const row of all) {
      const full = fuzzyMatch(row.path, query);
      if (full === null) continue;
      // A basename hit outranks the same characters spread across the path;
      // painting always uses the full-path hits, which index the displayed row.
      const base = fuzzyMatch(row.path.slice(row.path.lastIndexOf("/") + 1), query);
      const score = Math.max(full.score, (base?.score ?? -Infinity) * 2);
      scored.push({ row: { ...row, hits: full.hits }, score });
    }
    scored.sort((a, b) => b.score - a.score || a.row.path.localeCompare(b.row.path));
    // Don't steal Enter or Tab from an existing file match, even for namesakes.
    return [...leading, ...scored.slice(0, MAX_ROWS).map((s) => s.row), ...agentRows, ...forgeRows];
  }, [files, sessions, agents, people, artifacts, canvases, integrations, forgeItems, integrationsLocked, integrationNeedle, query]);

  const pickRow = (row: Row): void => {
    if (row.kind === "person") onPickPerson?.(row.person);
    else if (row.kind === "integration") onPickIntegration?.(row.integration.url);
    else if (row.kind === "namespace") onPickNamespace?.(row.prefix);
    else if (row.kind === "session") onPickSession?.(row.tabId);
    else if (row.kind === "agent") onPickAgent?.(row.address.ref);
    else if (row.kind === "artifact") onPickArtifact?.(row.tabId);
    else if (row.kind === "canvas") onPickCanvas?.(row.tabId);
    else if (row.kind === "forge") onPickForge?.(row.item);
    else onPick(pickPath(row));
  };

  const { active, setActive, activeRef, handleKey } = usePaletteNav({
    items: rows,
    resetKey: query,
    acceptTab: true,
    onPick: pickRow,
    onClose,
  });

  // Preserve the highlighted row by identity when asynchronous results arrive
  // while the query itself has not changed.
  const prevQueryRef = useRef(query);
  const prevActiveRef = useRef(active);
  const prevForgeRef = useRef(forgeItems);
  const selectedKeyRef = useRef<string | null>(rows[active] ? rowKey(rows[active]!) : null);
  useEffect(() => {
    const forgeChanged = prevForgeRef.current !== forgeItems;
    const userMoved = prevActiveRef.current !== active;
    prevForgeRef.current = forgeItems;
    prevActiveRef.current = active;
    if (forgeChanged && !userMoved && prevQueryRef.current === query && selectedKeyRef.current !== null) {
      const preserved = rows.findIndex((r) => rowKey(r) === selectedKeyRef.current);
      if (preserved !== -1 && preserved !== active) {
        prevActiveRef.current = preserved;
        setActive(preserved);
        return;
      }
    }
    prevQueryRef.current = query;
    selectedKeyRef.current = rows[active] ? rowKey(rows[active]!) : null;
  }, [rows, active, query, forgeItems, setActive]);

  useImperativeHandle(ref, () => ({ handleKey }), [handleKey]);

  const shell =
    "animate-pop-up origin-bottom edge-lit absolute inset-x-0 bottom-full z-20 mb-2 rounded-lg border border-line-strong bg-overlay";

  if (rows.length === 0) {
    return (
      <div className={cn(shell, "px-3 py-2.5")}>
        <p className="text-xs text-ink-dim">
          {integrationsLocked
            ? "no integration matches "
            : people.length > 0
              ? "no person or file matches "
              : "no file matches "}
          <span className="font-mono text-ink-mid">@{query}</span>
        </p>
        {!integrationsLocked && forgeError && (
          <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-line pt-1.5 text-xs text-ink-dim">
            <span className="min-w-0 truncate">Forge: {forgeError}</span>
            {onRetryForge && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onRetryForge}
                className="shrink-0 font-medium text-signal hover:underline"
              >
                Retry
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const selected = rows[active];
  const sectionOf = (row: Row): "person" | "integration" | "artifact" | "canvas" | "session" | "agent" | "file" | "forge" =>
    row.kind === "namespace" ? "integration" : row.kind;
  const firstFile = rows.findIndex((row) => row.kind === "file");
  const resolvedFirstFile = firstFile === -1 ? rows.length : firstFile;
  return (
    <PaletteList className={cn(shell, "max-h-[min(18rem,calc(var(--app-viewport-height,100dvh)*0.45))] py-1")}>
      {agents.length > 0 && (
        <span role="status" className="sr-only">
          {selected?.kind === "agent" && `Message ${selected.path}, ${selected.address.detail}`}
        </span>
      )}
      {rows.map((row, i) => {
        const section = sectionOf(row);
        const prevSection = i === 0 ? null : sectionOf(rows[i - 1]!);
        const key = rowKey(row);
        return (
          <Fragment key={key}>
            {section !== "file" && section !== prevSection && (
              <div className="px-3 pb-0.5 pt-1">
                <Label>
                  {section === "person"
                    ? "People"
                    : section === "integration"
                      ? "Integrations"
                      : section === "artifact"
                        ? "Artifacts"
                        : section === "canvas"
                          ? "Canvases"
                          : section === "agent"
                            ? "Agents"
                            : section === "forge"
                              ? "Forge"
                              : "sessions"}
                </Label>
              </div>
            )}
            {i === resolvedFirstFile && resolvedFirstFile > 0 && <div className="my-1 border-t border-line" />}
            <button
              type="button"
              data-mention-person={row.kind === "person" ? row.person.displayName : undefined}
              data-mention-integration={row.kind === "integration" ? row.integration.url : undefined}
              data-mention-namespace={row.kind === "namespace" ? row.prefix : undefined}
              data-mention-session={row.kind === "session" ? row.tabId : undefined}
              data-mention-agent={row.kind === "agent" ? `${row.address.ref.hostId}:${row.address.ref.agentId}` : undefined}
              aria-label={row.kind === "agent" ? `Message ${row.path}, ${row.address.detail}` : undefined}
              data-mention-artifact={row.kind === "artifact" ? row.tabId : undefined}
              data-mention-forge={row.kind === "forge" ? forgeMentionUri(row.item) : undefined}
              ref={i === active ? activeRef : null}
              // Keep the caret in the editor when picking a row.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pickRow(row)}
              className={cn(
                "flex w-full gap-2 px-3 py-1 text-left",
                compact ? "min-h-11 items-center" : "items-baseline",
                i === active ? "bg-hover" : "hover:bg-raised",
              )}
            >
              {row.kind === "agent" && row.address.mark && row.address.accent && (
                <AgentMark
                  profile={{ mark: row.address.mark, accent: row.address.accent, imageDigest: row.address.imageDigest ?? null }}
                  size={16}
                  busy={false}
                  decorative
                  hostId={row.address.ref.hostId}
                />
              )}
              {row.kind === "forge" && (
                <span className="shrink-0 font-mono text-xs text-ink-dim">
                  {forgeKindLabel(row.item.kind)} #{row.item.number}
                </span>
              )}
              <span
                className={cn(
                  "min-w-0 truncate text-xs text-ink",
                  row.kind === "file" && "flex-1 font-mono",
                  (row.kind === "person" || row.kind === "session" || row.kind === "artifact" || row.kind === "canvas" || row.kind === "agent" || row.kind === "forge") && "flex-1",
                  (row.kind === "integration" || row.kind === "namespace") && "shrink-0",
                )}
              >
                {highlightRuns(row.path, row.hits).map((part, j) => (
                  <span key={j} className={part.hit ? "text-signal" : undefined}>
                    {part.text}
                  </span>
                ))}
              </span>
              {(row.kind === "integration" || row.kind === "namespace") && row.detail !== "" && (
                <span className="min-w-0 flex-1 truncate text-xs text-ink-dim">
                  {row.detail}
                </span>
              )}
              {row.kind === "agent" && (
                <span className="max-w-[60%] truncate text-xs text-ink-dim">
                  <bdi>{row.address.detail}</bdi>
                </span>
              )}
              {row.kind === "forge" && (
                <span className="max-w-[30%] shrink-0 truncate font-mono text-[11px] text-ink-dim">
                  {row.item.repo}
                </span>
              )}
              {row.kind === "forge" && (
                <Chip tone={!row.item.draft && row.item.state === "open" ? "signal" : undefined}>
                  {row.item.draft ? "draft" : row.item.state}
                </Chip>
              )}
              {row.kind === "integration" && row.integration.active === true && (
                <Chip tone="signal" title="Computer use is loaded in this session">
                  Loaded
                </Chip>
              )}
              {row.kind === "person" && (
                <Chip tone={row.person.kind === "agent" ? "copper" : "signal"}>{row.detail}</Chip>
              )}
              {row.kind === "integration" && <Chip>{row.badge}</Chip>}
              {row.kind === "namespace" && <Chip>{row.prefix}</Chip>}
              {row.isDir && <Chip>dir</Chip>}
            </button>
          </Fragment>
        );
      })}
      {!integrationsLocked && forgeError && (
        <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-1.5 text-xs text-ink-dim">
          <span className="min-w-0 truncate">Forge: {forgeError}</span>
          {onRetryForge && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onRetryForge}
              className="shrink-0 font-medium text-signal hover:underline"
            >
              Retry
            </button>
          )}
        </div>
      )}
      {!integrationsLocked && truncated && (
        <div className="border-t border-line px-3 pb-1 pt-1.5">
          <Label>{`listing capped at ${CAP_LABEL} files — keep typing to narrow`}</Label>
        </div>
      )}
    </PaletteList>
  );
}

/**
 * Dir rows insert without the trailing slash: omp's mention token ends at
 * whitespace and the picker adds the trailing space itself, and a bare `@dir`
 * still resolves to the directory at send time.
 */
function pickPath(row: Row): string {
  return row.isDir ? row.path.slice(0, -1) : row.path;
}
