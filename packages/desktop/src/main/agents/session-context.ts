import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { parseSessionPrefix } from "@omp-ui/core";
import {
  firstSentenceExtract,
  projectSessionMessageProse,
  stableMessageAnchor,
} from "@omp-ui/core/agents/session-prose";
import { canonical, hash, scanSecrets, type AgentStore } from "@omp-ui/core/agents/store";
import { hasSecretPayload } from "@omp-ui/core/agents/store-studio";
import type {
  AgentRef,
  ContextChoice,
  ContextPreview,
  ContextPreviewEntry,
  ReviewedContext,
} from "@omp-ui/core/agents/types";
import type { VerifiedSessionContextData } from "@omp-ui/core/agents/store-participation";

const MAX_SESSION_FILE_BYTES = 8 * 1024 * 1024;
const TAIL_READ_BYTES = 64 * 1024;
const CONTEXT_BUDGET_BYTES = 16 * 1024;
const KNOWLEDGE_BUDGET_BYTES = 4 * 1024;
const REVIEW_TTL_MS = 5 * 60 * 1000;

export interface LiveAgentOrigin {
  tabId: string;
  sessionId: string;
  root: string;
  lineage: string;
  processKey: string;
  currentLeaf: string | null;
  privateSession: boolean;
  admissionBlocked: boolean;
  turnRunning: boolean;
  awaitingHuman: boolean;
  pendingPlan: boolean;
  modelHold: boolean;
  planMode: boolean;
  fleetWakeBridgeLoaded: boolean;
  viewed?: boolean;
  hasQueuedPrompt?: boolean;
  /** True when the real SessionManager supplies onAdmittedClientPrompt callbacks. */
  tracksAdmittedPrompts?: boolean;
}

/** Owner-issued expiring context review record; callers cannot forge or extend expiresAt. */
const issuedContextReviews = new Map<string, { expiresAt: number; hostId: string; agentId: string; sessionId: string; processKey: string }>();

export function clearIssuedContextReviews(hostId?: string): void {
  if (!hostId) {
    issuedContextReviews.clear();
    return;
  }
  for (const [digest, entry] of issuedContextReviews) {
    if (entry.hostId === hostId) issuedContextReviews.delete(digest);
  }
}

interface RawBranchRow {
  id?: string;
  parentId?: string | null;
  type?: string;
  message?: unknown;
}

/**
 * Safely reads the current active OMP branch of a non-private session file
 * using O_NOFOLLOW, regular-file & nlink checks, and the 8 MiB file safety bound.
 * Follows parentId pointers from the active leaf (or last entry if leaf is absent)
 * so entries outside the current branch are strictly excluded.
 */
export interface SessionBranchSnapshot {
  entries: ContextPreviewEntry[];
  exclusions: string[];
  leafId: string | null;
}

export function readCurrentSessionBranch(
  root: string,
  lineage: string,
  sessionId: string,
  currentLeaf: string | null,
): SessionBranchSnapshot {
  if (basename(lineage) !== lineage || lineage === "." || lineage === "..") {
    throw new Error("Invalid session lineage");
  }
  const dir = join(realpathSync(root), lineage);
  if (realpathSync(dir) !== dir) throw new Error("Invalid session lineage");
  const files = readdirSync(dir).filter((f) => f.endsWith(`_${sessionId}.jsonl`));
  if (files.length !== 1) throw new Error("Session transcript unavailable");
  const fd = openSync(join(dir, files[0]!), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let contents: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe session transcript file");
    if (stat.size > MAX_SESSION_FILE_BYTES) {
      throw new Error("Session exceeds 8 MiB safety bound; use manual paste or a selected visible quote");
    }
    contents = readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }

  if (parseSessionPrefix(contents.slice(0, 4096)).id !== sessionId) {
    throw new Error("Session header mismatch");
  }

  const lines = contents.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { entries: [], exclusions: [], leafId: null };
  const first = JSON.parse(lines[0]!) as RawBranchRow;
  const headerIdx = first.type === "title" ? 1 : 0;
  const header = lines[headerIdx] ? (JSON.parse(lines[headerIdx]!) as RawBranchRow) : null;
  if (header?.type !== "session") throw new Error("Missing session header");

  const byId = new Map<string, RawBranchRow>();
  const ordered: RawBranchRow[] = [];
  for (const line of lines.slice(headerIdx + 1)) {
    let row: RawBranchRow;
    try {
      row = JSON.parse(line) as RawBranchRow;
    } catch {
      continue;
    }
    if (typeof row.id === "string" && row.id.length > 0) {
      byId.set(row.id, row);
    }
    ordered.push(row);
  }

  // Reconstruct active branch via parentId walk from currentLeaf (or last row with an id).
  let leaf = currentLeaf && byId.has(currentLeaf) ? currentLeaf : null;
  if (!leaf) {
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (typeof ordered[i]!.id === "string") {
        leaf = ordered[i]!.id!;
        break;
      }
    }
  }

  // Fail closed when currentLeaf is supplied and absent, or when parent pointers exist
  // but form an ambiguous/disconnected branch.
  if (currentLeaf !== null && !byId.has(currentLeaf)) {
    throw new Error("Active branch leaf could not be verified on disk");
  }
  const hasAnyParentLinks = ordered.some((r) => typeof r.parentId === "string" && r.parentId.length > 0);
  if (hasAnyParentLinks && currentLeaf === null) {
    // Check whether there are multiple leaf tips (ambiguous branch without verified leafId)
    const referencedAsParent = new Set<string>();
    for (const r of ordered) {
      if (typeof r.parentId === "string") referencedAsParent.add(r.parentId);
    }
    const tips = ordered.filter((r) => typeof r.id === "string" && !referencedAsParent.has(r.id));
    if (tips.length > 1) {
      throw new Error("Session has multiple branches and active leaf could not be verified; use manual paste");
    }
  }

  const branchRows: RawBranchRow[] = [];
  if (leaf && byId.has(leaf)) {
    const visited = new Set<string>();
    let cur: string | null | undefined = leaf;
    while (cur && byId.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      const row: RawBranchRow = byId.get(cur)!;
      branchRows.push(row);
      cur = typeof row.parentId === "string" ? row.parentId : null;
    }
    if (cur && !byId.has(cur)) {
      throw new Error("Session branch parent link is broken");
    }
    branchRows.reverse();
  } else if (!hasAnyParentLinks) {
    branchRows.push(...ordered);
  } else {
    throw new Error("Active session branch could not be reconstructed");
  }

  // Respect compaction boundary (matching R/lib/session-rewind.ts): drop every entry
  // before the newest on-path compaction's `firstKeptEntryId` (or `providerReplayThroughEntryId` + 1
  // when remote compaction writes empty `firstKeptEntryId: ""`), so pre-compaction prose that is no
  // longer visible is NEVER leaked into agent consultations.
  let visibleStart = 0;
  for (let i = branchRows.length - 1; i >= 0; i--) {
    const r = branchRows[i] as Record<string, unknown>;
    if (r.type !== "compaction") continue;
    const kept = typeof r.firstKeptEntryId === "string" ? r.firstKeptEntryId : undefined;
    if (kept === undefined) break;
    if (kept === "") {
      const replayThrough = typeof r.providerReplayThroughEntryId === "string" ? r.providerReplayThroughEntryId : undefined;
      if (replayThrough !== undefined) {
        const at = branchRows.findIndex((e) => e.id === replayThrough);
        if (at !== -1) visibleStart = at + 1;
      }
      break;
    }
    const at = branchRows.findIndex((e) => e.id === kept);
    if (at !== -1) visibleStart = at;
    break;
  }

  const exclusionsSet = new Set<string>();
  if (visibleStart > 0) exclusionsSet.add("Pre-compaction messages no longer in visible context");
  const occurrences = new Map<string, number>();
  const entries: ContextPreviewEntry[] = [];

  for (let i = visibleStart; i < branchRows.length; i++) {
    const row = branchRows[i]!;
    if (row.type !== "message") {
      if (row.type === "custom_message" || row.type === "custom") {
        exclusionsSet.add("Hidden/custom messages and wake cards");
      }
      continue;
    }
    const msg = row.message as Record<string, unknown> | undefined;
    if (!msg) continue;
    if (msg.role === "toolResult" || msg.role === "system") {
      exclusionsSet.add("System prompts and tool results");
      continue;
    }
    if (Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b && typeof b === "object") {
          const t = (b as Record<string, unknown>).type;
          if (t === "thinking") exclusionsSet.add("Model thinking and narration");
          else if (t === "image") exclusionsSet.add("Images and screenshots");
          else if (t === "toolCall") exclusionsSet.add("Tool calls and outputs");
        }
      }
    }
    const entryId = typeof row.id === "string" && row.id ? row.id : `row-${i}`;
    const projected = projectSessionMessageProse(entryId, msg);
    if (!projected) continue;
    if (scanSecrets(projected.text) || hasSecretPayload(projected.text)) {
      exclusionsSet.add("Messages containing secret-like tokens");
      continue;
    }
    const keyBase = `${projected.role}\0${projected.text}`;
    const occ = occurrences.get(keyBase) ?? 0;
    occurrences.set(keyBase, occ + 1);
    const anchor = stableMessageAnchor(sessionId, projected.role, projected.text, occ);
    const stableIdHash = hash(JSON.stringify([sessionId, entryId, projected.role, projected.text]));
    const stableId = `${stableIdHash.slice(0, 8)}-${stableIdHash.slice(8, 12)}-4${stableIdHash.slice(13, 16)}-8${stableIdHash.slice(17, 20)}-${stableIdHash.slice(20, 32)}`;
    entries.push({
      id: stableId,
      entryId,
      role: projected.role,
      text: projected.text,
      anchor,
    });
  }

  return { entries, exclusions: [...exclusionsSet], leafId: leaf };
}

/**
 * Tail-only fast path for `SessionParticipation.onFrame`: verifies the same
 * path confinement, fd safety, size bound, and 4 KiB header as
 * `readCurrentSessionBranch`, then reads only the trailing 64 KiB when the file
 * exceeds 64 KiB and `currentLeaf` is known. Consumes only the final
 * `(user, assistant)` pair (`entries.slice(-2)`) and `leafId` (`exclusions` is
 * unused by `SessionParticipation.onFrame`). Falls back to the full parse on
 * any ambiguity, compaction boundary, secret redaction, missing parent link, or
 * duplicate prior message text so `stableMessageAnchor` occurrence indices and
 * fail-closed semantics stay identical.
 */
export function readCurrentSessionBranchTail(
  root: string,
  lineage: string,
  sessionId: string,
  currentLeaf: string | null,
): SessionBranchSnapshot {
  if (basename(lineage) !== lineage || lineage === "." || lineage === "..") {
    throw new Error("Invalid session lineage");
  }
  const dir = join(realpathSync(root), lineage);
  if (realpathSync(dir) !== dir) throw new Error("Invalid session lineage");
  const files = readdirSync(dir).filter((f) => f.endsWith(`_${sessionId}.jsonl`));
  if (files.length !== 1) throw new Error("Session transcript unavailable");
  const filePath = join(dir, files[0]!);
  const fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let headerText: string;
  let tailText: string;
  let fileSize: number;
  let shouldFallback = false;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe session transcript file");
    if (stat.size > MAX_SESSION_FILE_BYTES) {
      throw new Error("Session exceeds 8 MiB safety bound; use manual paste or a selected visible quote");
    }
    fileSize = stat.size;
    if (stat.size <= TAIL_READ_BYTES || currentLeaf === null) {
      shouldFallback = true;
      headerText = "";
      tailText = "";
    } else {
      const headerLen = Math.min(4096, stat.size);
      const headerBuf = Buffer.allocUnsafe(headerLen);
      let headerRead = 0;
      while (headerRead < headerLen) {
        const n = readSync(fd, headerBuf, headerRead, headerLen - headerRead, headerRead);
        if (n <= 0) break;
        headerRead += n;
      }
      headerText = headerBuf.subarray(0, headerRead).toString("utf8");

      const tailOffset = stat.size - TAIL_READ_BYTES;
      const tailBuf = Buffer.allocUnsafe(TAIL_READ_BYTES);
      let tailRead = 0;
      while (tailRead < TAIL_READ_BYTES) {
        const n = readSync(fd, tailBuf, tailRead, TAIL_READ_BYTES - tailRead, tailOffset + tailRead);
        if (n <= 0) break;
        tailRead += n;
      }
      tailText = tailBuf.subarray(0, tailRead).toString("utf8");
    }
  } finally {
    closeSync(fd);
  }

  if (shouldFallback) {
    return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
  }

  if (parseSessionPrefix(headerText).id !== sessionId) {
    throw new Error("Session header mismatch");
  }

  const firstNewline = tailText.indexOf("\n");
  if (firstNewline === -1) {
    return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
  }

  const tailLines = tailText.slice(firstNewline + 1).split("\n").filter((l) => l.trim().length > 0);
  const byId = new Map<string, RawBranchRow>();
  for (const line of tailLines) {
    let row: RawBranchRow;
    try {
      row = JSON.parse(line) as RawBranchRow;
    } catch {
      return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
    }
    if (typeof row.id === "string" && row.id.length > 0) {
      byId.set(row.id, row);
    }
  }

  const leafRow = byId.get(currentLeaf!);
  const parentId = typeof leafRow?.parentId === "string" && leafRow.parentId.length > 0 ? leafRow.parentId : null;
  const parentRow = parentId ? byId.get(parentId) : undefined;
  if (!leafRow || !parentRow || leafRow.type !== "message" || parentRow.type !== "message") {
    return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
  }
  // Ensure neither row is a compaction boundary and no compaction sits between them
  // (already guaranteed since parentRow is leafRow's direct parent and both are type === "message").
  const pair: [RawBranchRow, RawBranchRow] = [parentRow, leafRow];
  const exclusionsSet = new Set<string>();
  const occurrences = new Map<string, number>();
  const entries: ContextPreviewEntry[] = [];

  for (const row of pair) {
    const msg = row.message as Record<string, unknown> | undefined;
    if (!msg || msg.role === "toolResult" || msg.role === "system") {
      return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
    }
    if (Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b && typeof b === "object") {
          const t = (b as Record<string, unknown>).type;
          if (t === "thinking") exclusionsSet.add("Model thinking and narration");
          else if (t === "image") exclusionsSet.add("Images and screenshots");
          else if (t === "toolCall") exclusionsSet.add("Tool calls and outputs");
        }
      }
    }
    const entryId = typeof row.id === "string" && row.id ? row.id : "";
    if (!entryId) return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
    const projected = projectSessionMessageProse(entryId, msg);
    if (!projected) return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
    if (scanSecrets(projected.text) || hasSecretPayload(projected.text)) {
      return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
    }
    const keyBase = `${projected.role}\0${projected.text}`;
    const occ = occurrences.get(keyBase) ?? 0;
    occurrences.set(keyBase, occ + 1);
    const anchor = stableMessageAnchor(sessionId, projected.role, projected.text, occ);
    const stableIdHash = hash(JSON.stringify([sessionId, entryId, projected.role, projected.text]));
    const stableId = `${stableIdHash.slice(0, 8)}-${stableIdHash.slice(8, 12)}-4${stableIdHash.slice(13, 16)}-8${stableIdHash.slice(17, 20)}-${stableIdHash.slice(20, 32)}`;
    entries.push({
      id: stableId,
      entryId,
      role: projected.role,
      text: projected.text,
      anchor,
    });
  }

  // Verify neither tail message's text appeared earlier in the file (which could
  // increment `occ` in `stableMessageAnchor`). Every earlier occurrence of
  // `e.text` must contain its first non-empty line literally inside some raw
  // JSON `"text"` block (multi-block `extractRawTextFromContent` joins blocks
  // with `"\n"`, so searching before the first `"\n"` still matches even when
  // an earlier message was split across multiple content blocks, and stripping
  // `<system-reminder>` / wire blocks never inserts new text into the first
  // line). If the first line is too short (< 8 bytes, e.g. empty/trivial or
  // heavily escaped) or any candidate byte needle matches anywhere before
  // `parentRow`, fall back to the full branch parse so `stableMessageAnchor`
  // occurrence indices stay 100% identical.
  if (entries.length === 2 && fileSize > TAIL_READ_BYTES) {
    const tailAnchorNeedles: Buffer[] = [];
    let duplicateCandidate = false;
    for (const e of entries) {
      const nl = e.text.indexOf("\n");
      const firstLine = (nl === -1 ? e.text : e.text.slice(0, nl)).trim();
      // Require an unambiguous first line without surrogate/control escapes that
      // might be encoded differently (e.g. \uXXXX vs literal UTF-8) in earlier JSON.
      const encoded = JSON.stringify(firstLine);
      const fullBuf = Buffer.from(encoded.slice(1, -1), "utf8");
      if (fullBuf.length < 8) {
        duplicateCandidate = true;
        break;
      }
      tailAnchorNeedles.push(fullBuf.length <= 128 ? fullBuf : fullBuf.subarray(0, 128));
    }
    if (!duplicateCandidate) {
      const prefixFd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const prefixStat = fstatSync(prefixFd);
        if (!prefixStat.isFile() || prefixStat.nlink !== 1 || prefixStat.size !== fileSize) {
          duplicateCandidate = true;
        } else {
          // Scan tail rows before parentRow in case a duplicate sits inside the 64 KiB tail.
          const parentMarker = Buffer.from(JSON.stringify(parentRow.id), "utf8");
          const tailBufAll = Buffer.from(tailText, "utf8");
          const parentPosInTail = tailBufAll.indexOf(parentMarker);
          const priorInTail = parentPosInTail > 0 ? tailBufAll.subarray(0, parentPosInTail) : null;
          for (const needle of tailAnchorNeedles) {
            if (priorInTail !== null && priorInTail.indexOf(needle) !== -1) {
              duplicateCandidate = true;
              break;
            }
          }
          if (!duplicateCandidate) {
            // Include the boundary into tailText (firstNewline + 1) so a match straddling
            // the 64 KiB split cannot slip past both prefix and priorInTail scans.
            const scanEnd = fileSize - TAIL_READ_BYTES + Buffer.byteLength(tailText.slice(0, firstNewline + 1), "utf8");
            const overlap = Math.max(0, ...tailAnchorNeedles.map((n) => n.length)) + 16;
            const chunkSize = 64 * 1024;
            const buf = Buffer.allocUnsafe(chunkSize);
            let offset = 0;
            while (offset < scanEnd && !duplicateCandidate) {
              const toRead = Math.min(chunkSize, scanEnd - offset);
              let got = 0;
              while (got < toRead) {
                const n = readSync(prefixFd, buf, got, toRead - got, offset + got);
                if (n <= 0) break;
                got += n;
              }
              if (got === 0) break;
              const slice = buf.subarray(0, got);
              for (const needle of tailAnchorNeedles) {
                if (slice.indexOf(needle) !== -1) {
                  duplicateCandidate = true;
                  break;
                }
              }
              if (offset + got >= scanEnd) break;
              offset += Math.max(1, got - overlap);
            }
          }
        }
      } finally {
        closeSync(prefixFd);
      }
    }
    if (duplicateCandidate) {
      return readCurrentSessionBranch(root, lineage, sessionId, currentLeaf);
    }
  }

  return { entries, exclusions: [...exclusionsSet], leafId: currentLeaf };
}

function loadApprovedKnowledge(
  store: AgentStore,
  agentId: string,
  knowledgeIds: readonly string[],
): { items: Array<{ id: string; title: string; text: string }>; overBudget: boolean } {
  const items: Array<{ id: string; title: string; text: string }> = [];
  let bytes = 0;
  for (const id of knowledgeIds) {
    const row = store.db
      .prepare("SELECT id,title,text FROM knowledge WHERE id=? AND agentId=? AND enabled=1 AND kind!='draft'")
      .get(id, agentId);
    if (!row) continue;
    const item = { id: String(row.id), title: String(row.title), text: String(row.text) };
    bytes += Buffer.byteLength(JSON.stringify(item), "utf8");
    items.push(item);
  }
  return { items, overBudget: bytes > KNOWLEDGE_BUDGET_BYTES };
}

function formatContextText(entries: readonly ContextPreviewEntry[], summary: boolean): string {
  if (entries.length === 0) return "";
  const lines = entries.map((e) => `${e.role === "user" ? "User" : "Assistant"}: ${e.text}`);
  return summary
    ? `[Local summary extract of recent visible messages]\n${lines.join("\n")}`
    : lines.join("\n\n");
}

export function previewSessionContext(
  store: AgentStore,
  origin: LiveAgentOrigin,
  ref: AgentRef,
  scope: ContextChoice,
  knowledgeIds: readonly string[],
  now: number,
): ContextPreview {
  if (ref.hostId !== store.hostId) throw new Error("Wrong agent host");
  if (origin.privateSession || origin.admissionBlocked) {
    throw new Error("Session is private or unavailable for agent consultation");
  }
  const agent = store.db.prepare("SELECT id,epoch,state FROM agents WHERE id=?").get(ref.agentId);
  if (!agent || agent.state !== "active") throw new Error("Agent must be active");
  const epoch = Number(agent.epoch);

  // scope.kind === "none" must work even on oversized (>8 MiB) or unmaterialized transcripts without reading disk.
  let branch: SessionBranchSnapshot = { entries: [], exclusions: [], leafId: origin.currentLeaf };
  if (scope.kind !== "none") {
    branch = readCurrentSessionBranch(origin.root, origin.lineage, origin.sessionId, origin.currentLeaf);
  }
  let selected: ContextPreviewEntry[] = [];
  let isSummary = false;

  if (scope.kind === "none") {
    selected = [];
  } else if (scope.kind === "selected") {
    const ids = scope.ids ?? [];
    if (ids.length > 12) throw new Error("At most 12 messages may be selected");
    const byId = new Map(branch.entries.map((e) => [e.id, e]));
    for (const id of ids) {
      const match = byId.get(id);
      if (!match) throw new Error("Selected message changed or is no longer on the current branch");
      selected.push(match);
    }
  } else if (scope.kind === "summary") {
    isSummary = true;
    // Latest four eligible human/reply pairs (up to 8 entries), first complete sentence <=400 chars
    selected = branch.entries.slice(-8).map((e) => ({
      ...e,
      text: firstSentenceExtract(e.text, 400),
    }));
  } else if (scope.kind === "visible") {
    selected = [...branch.entries];
  }

  const contextText = formatContextText(selected, isSummary);
  const totalBytes = Buffer.byteLength(contextText, "utf8");
  const knowledge = loadApprovedKnowledge(store, ref.agentId, knowledgeIds);
  const overBudget = totalBytes > CONTEXT_BUDGET_BYTES || knowledge.overBudget;
  const expiresAt = now + REVIEW_TTL_MS;

  // Bind exact knowledge revisions into the context digest so edited/disabled notes invalidate review.
  const knowledgeRevs = knowledge.items.map((k) => {
    const rev = store.db.prepare("SELECT revision FROM knowledge WHERE id=? AND agentId=?").get(k.id, ref.agentId);
    return { id: k.id, revision: Number(rev?.revision ?? 0) };
  });
  const digest = hash(
    canonical({
      hostId: store.hostId,
      agentId: ref.agentId,
      epoch,
      sessionId: origin.sessionId,
      processKey: origin.processKey,
      leafId: branch.leafId,
      scope,
      contextText,
      knowledge: knowledge.items,
      knowledgeRevs,
    }),
  );
  // Record owner-bound review expiry so verifySessionContext never trusts a caller-fabricated expiresAt.
  issuedContextReviews.set(digest, {
    expiresAt,
    hostId: store.hostId,
    agentId: ref.agentId,
    sessionId: origin.sessionId,
    processKey: origin.processKey,
  });
  if (issuedContextReviews.size > 512) {
    for (const [k, v] of issuedContextReviews) {
      if (v.expiresAt <= now) issuedContextReviews.delete(k);
    }
  }

  return {
    sessionId: origin.sessionId,
    scope,
    digest,
    expiresAt,
    entries: selected,
    exclusions: branch.exclusions,
    totalBytes,
    budgetBytes: CONTEXT_BUDGET_BYTES,
    truncated: false,
    overBudget,
    knowledge: knowledge.items,
    ...(overBudget ? { error: "Selected context or knowledge exceeds the 16 KiB / 4 KiB budget. Choose a narrower scope." } : {}),
  };
}

export function verifySessionContext(
  store: AgentStore,
  origin: LiveAgentOrigin,
  ref: AgentRef,
  review: ReviewedContext,
  now: number,
  options?: { allowInternalReverify?: boolean },
): VerifiedSessionContextData {
  if (review.sessionId !== origin.sessionId) throw new Error("Session mismatch");
  if (review.expiresAt <= now) throw new Error("Context review expired; preview again");
  const issued = issuedContextReviews.get(review.digest);
  if (!options?.allowInternalReverify) {
    if (
      !issued ||
      issued.hostId !== store.hostId ||
      issued.agentId !== ref.agentId ||
      issued.sessionId !== origin.sessionId ||
      issued.processKey !== origin.processKey ||
      issued.expiresAt <= now
    ) {
      throw new Error("Context review expired or unissued; preview again");
    }
  }
  const fresh = previewSessionContext(store, origin, ref, review.scope, review.knowledgeIds, now);
  if (fresh.overBudget) throw new Error(fresh.error ?? "Context exceeds budget");
  if (fresh.digest !== review.digest) {
    throw new Error("Session context changed since preview; review again");
  }
  const latestAnchor = fresh.entries.at(-1)?.anchor ?? stableMessageAnchor(origin.sessionId, "user", "", 0);
  return {
    sessionId: origin.sessionId,
    tabId: origin.tabId,
    processKey: origin.processKey,
    scope: review.scope,
    digest: fresh.digest,
    anchor: latestAnchor,
    contextText: formatContextText(fresh.entries, review.scope.kind === "summary"),
    knowledge: fresh.knowledge,
  };
}
