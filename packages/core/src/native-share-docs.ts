/**
 * Explicitly shared, session-scoped Markdown documents: pure, browser-safe
 * protocol and host-authoritative per-character sequence CRDT.
 *
 * Zero `node:` imports. Both the host (`NativeShareManager`) and the renderer
 * import the same merge/undo routines so an optimistic local projection and
 * the accepted host revision follow identical convergence rules.
 *
 * Opaque `docId`s are never checkout paths; document bytes never enter
 * `state:changed`, `state:get`, or any owner-independent cache.
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export type DocAuthorKind = "host" | "guest" | "member";

export interface DocAuthor {
  key: string;
  name: string;
  kind: DocAuthorKind;
}

/** Opaque host-issued document id; never a checkout path. */
export type SharedDocId = string; // "doc_" + 32 lowercase hex
export type DocEpoch = string; // UUID
export type SharedDocAccess = "read" | "edit";

export interface SharedDocGrant {
  docId: SharedDocId;
  tabId: string;
  title: string; // owner-chosen display title, at most 120 chars
  access: SharedDocAccess;
}

export interface SharedDocCursor {
  author: DocAuthor;
  anchor: number; // offset in the accepted revision at send time
  head: number; // anchor === head means a caret
  hidePresence: boolean; // true suppresses broadcast of this author's cursor/selection
}

export interface SharedDocRevision {
  docId: SharedDocId;
  epoch: DocEpoch;
  revision: number; // accepted count, starts at 0
  text: string; // at most 256 KiB UTF-16 units
  hash: string; // sha256 of ["shared-doc-v1", epoch, revision, text]
  saved: boolean; // true once the host wrote a snapshot to disk
  updatedBy: DocAuthor;
  updatedAtMs: number;
}

export interface SharedDocOpContext {
  before: string;
  after: string;
  offset: number;
}

export interface SharedDocUndoGroup {
  groupId: string;
  before: string;
  after: string;
}

export interface SharedDocOp {
  opId: string; // UUID, idempotency receipt per author
  epoch: DocEpoch;
  baseRevision: number; // accepted revision the client generated this op from
  context: SharedDocOpContext; // context around the edit in baseRevision text
  from: number; // start of replacement in author's local buffer after rebase
  to: number; // end of replacement in author's local buffer after rebase
  insert: string;
  undoGroup?: SharedDocUndoGroup; // per-author undo only
}

export interface SharedDocConflict {
  reason: "diverged" | "rejected" | "rate_limited";
  message: string;
}

export interface SharedDocAck {
  docId: SharedDocId;
  epoch: DocEpoch;
  revision: number;
  appliedOpIds: string[]; // includes already-known duplicate opIds
  text?: string; // authoritative text when client is behind or diverged
  hash?: string;
  conflict?: SharedDocConflict;
}

export type SharedDocEdit =
  | { kind: "create"; tabId?: string; epoch: DocEpoch; title: string; text: string }
  | { kind: "rename"; docId: SharedDocId; title: string }
  | { kind: "grant"; docId: SharedDocId; principal: "guest" | "person"; principalId: string; access: SharedDocAccess }
  | { kind: "revoke"; docId: SharedDocId; principal: "guest" | "person"; principalId: string }
  | { kind: "delete"; docId: SharedDocId };

export interface SharedDocSendSelection {
  docId: SharedDocId;
  epoch: DocEpoch;
  revision: number;
  hash: string;
  from: number;
  to: number;
  quoteHash: string; // sha256 of the exact selected substring
  note?: string; // optional owner/participant note, at most 2000 chars
}

export interface SharedDocSendPayload {
  docId: SharedDocId;
  revision: number;
  hash: string;
  quote: string; // Markdown excerpt, at most 8 KiB
  author: DocAuthor;
  note?: string;
}

export interface DocSyncCursor {
  sinceRevision: number;
  cursor?: SharedDocCursor | null;
}

export interface SharedDocSyncResult {
  revision: SharedDocRevision | null;
  cursors: SharedDocCursor[];
  grantsChanged?: number;
}

export const SHARED_DOC_ID_RE = /^doc_[0-9a-f]{32}$/;
export const SHARED_DOC_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const SHARED_DOC_HASH_RE = /^[0-9a-f]{64}$/;
export const SHARED_DOC_TEXT_MAX = 256 * 1024; // UTF-16 units
export const SHARED_DOC_TITLE_MAX = 120;
export const SHARED_DOC_NOTE_MAX = 2000;
export const SHARED_DOC_QUOTE_MAX = 8 * 1024;
export const SHARED_DOC_CONTEXT_MAX = 128;
export const SHARED_DOC_INSERT_MAX = 64 * 1024;
export const SHARED_DOC_MAX_OPS_PER_SYNC = 512;
export const SHARED_DOC_MAX_PRESENCE = 32;

export const DOC_PROSE = "Please consider the selected shared document excerpt.";

const encoder = new TextEncoder();

export function sharedDocHash(epoch: DocEpoch, revision: number, text: string): string {
  const payload = JSON.stringify(["shared-doc-v1", epoch, revision, text]);
  return bytesToHex(sha256(encoder.encode(payload)));
}

export function sharedDocSubstringHash(text: string): string {
  return bytesToHex(sha256(encoder.encode(text)));
}


export function isSharedDocId(value: unknown): value is SharedDocId {
  return typeof value === "string" && SHARED_DOC_ID_RE.test(value);
}

export function isDocEpoch(value: unknown): value is DocEpoch {
  return typeof value === "string" && SHARED_DOC_UUID_RE.test(value);
}

export function isSharedDocHash(value: unknown): value is string {
  return typeof value === "string" && SHARED_DOC_HASH_RE.test(value);
}

/** Stable per-atom total order: Lamport clock, site id, then per-site insertion index. */
export function compareAtomIds(a: AtomId, b: AtomId): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  return a[2] - b[2];
}

export type AtomId = readonly [lamport: number, siteId: string, seq: number];

export interface DocAtom {
  id: AtomId;
  ch: string;
  deleted: boolean;
  author: string;
  groupId: string | null;
  /** Author key that last deleted this atom, if known. */
  deletedBy?: string;
  /** Set on a resurrected tombstone so a redo never revives the same atom twice. */
  resurrected?: boolean;
}

/** Serialized CRDT state — plain JSON, persisted by SharedDocumentStore. */
export interface SharedDocAtoms {
  epoch: DocEpoch;
  revision: number;
  lamport: number;
  atoms: DocAtom[];
}

export interface DocSiteIdentity {
  /** Stable per-author site id (host is always "host"). */
  siteId: string;
  author: DocAuthor;
}

export const HOST_SITE_ID = "host";
export const HOST_AUTHOR: DocAuthor = { key: "host", name: "Host", kind: "host" };

export function emptyAtoms(epoch: DocEpoch): SharedDocAtoms {
  return { epoch, revision: 0, lamport: 0, atoms: [] };
}

export function atomsToText(state: SharedDocAtoms): string {
  let text = "";
  for (const atom of state.atoms) {
    if (!atom.deleted) text += atom.ch;
  }
  return text;
}

/** UTF-16 visible offset → atom index. Returns atoms.length for offset === text.length. */
function visibleIndexToAtomIndex(atoms: readonly DocAtom[], offset: number): number {
  let seen = 0;
  for (let i = 0; i < atoms.length; i += 1) {
    if (atoms[i]!.deleted) continue;
    if (seen === offset) return i;
    seen += atoms[i]!.ch.length;
  }
  if (seen === offset) return atoms.length;
  return -1;
}

/** Offsets in a UTF-16 string, matching CodeMirror document positions. */
export function contextOffset(text: string, context: SharedDocOpContext): number | null {
  if (!Number.isSafeInteger(context.offset) || context.offset < 0 || context.offset > text.length) {
    return null;
  }
  const { before, after } = context;
  // Fast path: the original context window survived verbatim.
  const start = context.offset - before.length;
  if (start >= 0 && start + before.length + after.length <= text.length &&
      text.slice(start, context.offset) === before &&
      text.slice(context.offset, context.offset + after.length) === after) {
    return context.offset;
  }
  // A concurrent edit may have inserted characters between `before` and
  // `after` (or at the edge of the context window). Find the unique anchor.
  const combined = before + after;
  const candidates: number[] = [];
  if (combined.length > 0) {
    let searchFrom = 0;
    while (searchFrom <= text.length - combined.length) {
      const found = text.indexOf(combined, searchFrom);
      if (found === -1) break;
      candidates.push(found + before.length);
      searchFrom = found + 1;
      if (candidates.length > 1) return null;
    }
    if (candidates.length === 1) return candidates[0]!;
  }
  // Split before/after anchors: require a unique leading prefix of `before`
  // plus `after` nearby so distant rewrites still produce a conflict.
  const fallback: number[] = [];
  if (before.length > 0 && after.length === 0) {
    // Pure insertion at the end of `before`. A concurrent edit may have split
    // `before`; anchor on its unique leading prefix and place the op at the
    // end of the concurrently extended text.
    const prefix = before.slice(0, Math.min(5, before.length));
    let matches = 0;
    let searchFrom = 0;
    while (searchFrom <= text.length - prefix.length) {
      const found = text.indexOf(prefix, searchFrom);
      if (found === -1) break;
      if (Math.abs(found - (context.offset - before.length)) > SHARED_DOC_CONTEXT_MAX) return null;
      matches += 1;
      if (matches > 1) return null;
      searchFrom = found + 1;
    }
    if (matches === 1) fallback.push(text.length);
  } else if (before.length > 0) {
    const prefix = before.slice(0, Math.min(5, before.length));
    let searchFrom = 0;
    while (searchFrom <= text.length - prefix.length) {
      const found = text.indexOf(prefix, searchFrom);
      if (found === -1) break;
      const resolved = found + prefix.length;
      if (
        Math.abs(resolved - context.offset) <= SHARED_DOC_CONTEXT_MAX &&
        text.slice(resolved, resolved + after.length) === after
      ) {
        fallback.push(resolved);
      }
      searchFrom = found + 1;
      if (fallback.length > 1) return null;
    }
  } else {
    let searchFrom = 0;
    while (searchFrom <= text.length - after.length) {
      const found = text.indexOf(after, searchFrom);
      if (found === -1) break;
      if (Math.abs(found - context.offset) <= SHARED_DOC_CONTEXT_MAX) fallback.push(found);
      searchFrom = found + 1;
      if (fallback.length > 1) return null;
    }
  }
  return fallback.length === 1 ? fallback[0]! : null;
}

/**
 * Rebases an op's `[from, to)` replacement from its context anchors onto `text`.
 * Returns the offsets in `text` where the op should apply, or null when the
 * context cannot be located unambiguously.
 */
export function rebaseOp(text: string, op: SharedDocOp): { from: number; to: number } | null {
  const offset = contextOffset(text, op.context);
  if (offset === null) return null;
  const delta = offset - op.context.offset;
  const from = op.from + delta;
  const to = op.to + delta;
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    to < from ||
    to > text.length
  ) {
    return null;
  }
  return { from, to };
}

/**
 * Rebases an op onto the current atom sequence using its `context` anchors,
 * falling back to positional shift when concurrent edits split the context
 * window. If the original context characters are completely gone, returns
 * null so the host reports a conflict rather than overwriting the client.
 */
export function rebaseOpOnAtoms(
  state: SharedDocAtoms,
  op: SharedDocOp,
): { from: number; to: number } | null {
  const currentText = atomsToText(state);
  if (op.baseRevision > state.revision) return null;
  const { before, after, offset } = op.context;
  const windowStart = offset - before.length;
  // An empty context means the op covers a whole-document replacement;
  // clamp `[from, to)` to the accepted revision's length.
  if (before.length === 0 && after.length === 0) {
    return { from: Math.min(op.from, currentText.length), to: Math.min(op.to, currentText.length) };
  }
  const exact = rebaseOp(currentText, op);
  if (exact !== null) return exact;
  const searchFrom = Math.max(0, windowStart - SHARED_DOC_CONTEXT_MAX);
  // A trailing insertion whose `after` context was split by a concurrent edit
  // stays at the end of the accepted text when its leading context is unique.
  if (after.length === 0 && op.from === op.to && op.to === offset && before.length > 0) {
    const prefix = before.slice(0, Math.min(8, before.length));
    const at = currentText.indexOf(prefix, searchFrom);
    if (at !== -1 && currentText.indexOf(prefix, at + 1) === -1) {
      return { from: currentText.length, to: currentText.length };
    }
  }
  // Otherwise anchor on the unique `before` text at the context window start.
  if (before.length > 0) {
    const at = currentText.indexOf(before, searchFrom);
    if (at === -1 || currentText.indexOf(before, at + 1) !== -1) return null;
    const shift = at - windowStart;
    const from = op.from + shift;
    const to = op.to + shift;
    if (from >= 0 && to >= from && to <= currentText.length) return { from, to };
  }
  return null;
}

export function makeOpContext(text: string, from: number, to: number): SharedDocOpContext {
  const before = text.slice(Math.max(0, from - SHARED_DOC_CONTEXT_MAX), from);
  const after = text.slice(to, to + SHARED_DOC_CONTEXT_MAX);
  return { before, after, offset: from };
}

export interface ApplyOpResult {
  ok: boolean;
  state: SharedDocAtoms;
  reason?: "diverged" | "rejected";
  message?: string;
  /** Atom ids inserted/deleted by this op, for per-author undo bookkeeping. */
  insertedIds?: AtomId[];
  restoredIds?: AtomId[];
  deletedIds?: AtomId[];
}

/**
 * Applies one contiguous replacement `[from, to) -> insert` to the atom
 * sequence. Inserted atoms receive Lamport timestamps ordered after every
 * atom currently present (and after the incoming state's lamport), so
 * concurrent inserts at the same position converge deterministically by
 * `(lamport, siteId)` while never overwriting one another.
 */
export function applyReplacement(
  state: SharedDocAtoms,
  from: number,
  to: number,
  insert: string,
  site: DocSiteIdentity,
  groupId: string | null = null,
  opts?: { restoreGroupId?: string },
): ApplyOpResult {
  const text = atomsToText(state);
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    from < 0 ||
    to < from ||
    to > text.length ||
    insert.length > SHARED_DOC_INSERT_MAX ||
    text.length - (to - from) + insert.length > SHARED_DOC_TEXT_MAX
  ) {
    return { ok: false, state, reason: "rejected", message: "Invalid or oversized document edit" };
  }

  const start = visibleIndexToAtomIndex(state.atoms, from);
  const end = visibleIndexToAtomIndex(state.atoms, to);
  if (start === -1 || end === -1 || end < start) {
    return { ok: false, state, reason: "rejected", message: "Document edit offsets are out of range" };
  }
  // Only an explicit undo/redo op (which carries an undoGroup id) may
  // resurrect tombstones; an ordinary insert near deleted atoms must not.
  const restoreDeleted =
    to > from &&
    opts?.restoreGroupId !== undefined &&
    groupId === opts.restoreGroupId &&
    state.atoms.slice(start, end).some(
      (atom) => atom.deleted && atom.groupId === opts.restoreGroupId && atom.resurrected !== true,
    );

  const atoms = state.atoms.slice();
  const resurrectedIds: AtomId[] = [];
  const deletedIds: AtomId[] = [];
  for (let i = start; i < end; i += 1) {
    const atom = atoms[i]!;
    if (atom.deleted) {
      if (restoreDeleted && atom.groupId === opts.restoreGroupId && atom.resurrected !== true) {
        atoms[i] = { ...atom, deleted: false, resurrected: true };
        resurrectedIds.push(atom.id);
      }
      continue;
    }
    atoms[i] = {
      ch: atom.ch,
      deleted: true,
      id: atom.id,
      author: atom.author,
      groupId: atom.groupId,
      deletedBy: site.author.key,
    };
    deletedIds.push(atom.id);
  }

  let maxLamport = state.lamport;
  let maxSeq = -1;
  for (const atom of atoms) {
    if (atom.id[0] > maxLamport) maxLamport = atom.id[0];
    if (atom.id[1] === site.siteId && atom.id[2] > maxSeq) maxSeq = atom.id[2];
  }
  const lamport = maxLamport + 1;
  const insertedIds: AtomId[] = [];
  const inserted: DocAtom[] = [];
  for (let i = 0; i < insert.length; i += 1) {
    const id: AtomId = [lamport, site.siteId, maxSeq + 1 + inserted.length];
    inserted.push({ id, ch: insert[i]!, deleted: false, author: site.author.key, groupId });
    insertedIds.push(id);
  }

  // Incoming inserts carry a higher Lamport clock than existing atoms, so
  // same-offset concurrent inserts order by siteId after all prior atoms at
  // that visible position (including visible ones) for order-independent merge.
  let insertAt = end;
  if (inserted.length > 0) {
    while (insertAt > start && atoms[insertAt - 1]!.id[0] === lamport) {
      insertAt -= 1;
    }
  }
  atoms.splice(insertAt, 0, ...inserted);

  return {
    ok: true,
    state: { epoch: state.epoch, revision: state.revision + 1, lamport, atoms },
    insertedIds,
    deletedIds,
    restoredIds: resurrectedIds,
  };
}

/**
 * Applies a host-accepted operation to a CRDT projection. `from`/`to` are
 * interpreted as visible offsets in the current projection (the host has
 * already rebased onto its accepted revision; clients first rebase pending
 * ops through `rebaseOp`).
 */
export function applySharedDocOp(
  state: SharedDocAtoms,
  op: Pick<SharedDocOp, "from" | "to" | "insert">,
  site: DocSiteIdentity,
  groupId: string | null = null,
  opts?: { restoreGroupId?: string },
): ApplyOpResult {
  return applyReplacement(state, op.from, op.to, op.insert, site, groupId, opts);
}

export interface UndoEntry {
  groupId: string;
  authorKey: string;
  insertedIds: AtomId[];
  deletedIds: AtomId[];
}

export interface UndoState {
  undo: UndoEntry[];
  redo: UndoEntry[];
}

export function emptyUndoState(): UndoState {
  return { undo: [], redo: [] };
}

function atomKey(id: AtomId): string {
  return `${id[0]}\0${id[1]}\0${id[2]}`;
}

/**
 * Builds the inverse replacement for one author's undo group: delete exactly
 * the atoms that author inserted in that group, and restore exactly the atoms
 * they deleted. Never touches another author's atoms.
 *
 * The host replays atom ids directly (`applyUndoEntry`), so this helper is
 * used by optimistic local projections before the host ack arrives.
 */
export function undoGroupReplacement(
  state: SharedDocAtoms,
  entry: UndoEntry,
): { from: number; to: number; insert: string; restoreGroupId: string; groupId: string } | null {
  const insertedSet = new Set(entry.insertedIds.map(atomKey));
  const deletedSet = new Set(entry.deletedIds.map(atomKey));
  let first = -1;
  let last = -1;
  const hasEffect = state.atoms.some((atom) => {
    const key = atomKey(atom.id);
    return (insertedSet.has(key) && !atom.deleted) ||
      (deletedSet.has(key) && atom.deleted && atom.resurrected !== true);
  });
  if (!hasEffect) return null;
  for (let i = 0; i < state.atoms.length; i += 1) {
    const atom = state.atoms[i]!;
    const key = atomKey(atom.id);
    const relevant =
      (insertedSet.has(key) && !atom.deleted) ||
      (deletedSet.has(key) && atom.deleted && atom.resurrected !== true);
    if (relevant) {
      if (first === -1) first = i;
      last = i;
    }
  }
  if (first === -1 || last === -1) return null;

  let from = 0;
  for (let i = 0; i < first; i += 1) {
    if (!state.atoms[i]!.deleted) from += 1;
  }
  let to = from;
  let insert = "";
  for (let i = first; i <= last; i += 1) {
    const atom = state.atoms[i]!;
    const key = atomKey(atom.id);
    if (insertedSet.has(key) && !atom.deleted) {
      to += 1;
    } else if (deletedSet.has(key) && atom.deleted && atom.resurrected !== true) {
      insert += atom.ch;
    } else if (!atom.deleted) {
      if (insert.length > 0) to += 1;
      else { from += 1; to += 1; }
    }
  }
  return { from, to, insert, restoreGroupId: entry.groupId, groupId: entry.groupId };
}

/**
 * Applies one undo/redo entry directly to atom ids on the host, deleting
 * exactly `insertedIds` and resurrecting exactly `deletedIds` (or vice versa
 * for redo). Never touches another author's atoms.
 */
export function applyUndoEntry(
  state: SharedDocAtoms,
  entry: UndoEntry,
  direction: "undo" | "redo",
  site: DocSiteIdentity,
): ApplyOpResult {
  const insertedSet = new Set(entry.insertedIds.map(atomKey));
  const deletedSet = new Set(entry.deletedIds.map(atomKey));
  const change = (atom: DocAtom): "remove" | "restore" | "keep" => {
    const key = atomKey(atom.id);
    if (direction === "undo") {
      if (insertedSet.has(key) && !atom.deleted) return "remove";
      if (deletedSet.has(key) && atom.deleted && atom.resurrected !== true) return "restore";
    } else {
      if (deletedSet.has(key) && !atom.deleted && atom.resurrected === true) return "remove";
      if (
        insertedSet.has(key) &&
        atom.deleted &&
        atom.resurrected !== true &&
        (atom.deletedBy === undefined || atom.deletedBy === entry.authorKey)
      ) {
        return "restore";
      }
    }
    return "keep";
  };
  const targets = new Map<number, "remove" | "restore">();
  for (let i = 0; i < state.atoms.length; i += 1) {
    const kind = change(state.atoms[i]!);
    if (kind !== "keep") targets.set(i, kind);
  }
  if (targets.size === 0) return { ok: false, state, reason: "rejected", message: "Nothing to undo" };

  const atoms = state.atoms.slice();
  const resurrectedIds: AtomId[] = [];
  const deletedIds: AtomId[] = [];
  for (const [index, kind] of targets) {
    const atom = atoms[index]!;
    if (kind === "remove") {
      atoms[index] = {
        ch: atom.ch,
        deleted: true,
        id: atom.id,
        author: atom.author,
        groupId: atom.groupId,
        deletedBy: entry.authorKey,
      };
      deletedIds.push(atom.id);
    } else {
      atoms[index] = { ...atom, deleted: false, resurrected: true };
      resurrectedIds.push(atom.id);
    }
  }
  let maxLamport = state.lamport;
  for (const atom of atoms) {
    if (atom.id[0] > maxLamport) maxLamport = atom.id[0];
  }
  void site;
  return {
    ok: true,
    state: { epoch: state.epoch, revision: state.revision + 1, lamport: maxLamport + 1, atoms },
    insertedIds: [],
    deletedIds,
    restoredIds: resurrectedIds,
  };
}

/** Top-level validation of a document op's shape, independent of transport codecs. */
export function validateSharedDocOp(op: SharedDocOp, epoch: DocEpoch): string | null {
  if (!isDocEpoch(op.epoch) || op.epoch !== epoch) return "Document epoch expired";
  if (!isDocEpoch(op.opId)) return "Invalid operation id";
  if (!Number.isSafeInteger(op.baseRevision) || op.baseRevision < 0) return "Invalid base revision";
  if (op.context === null || typeof op.context !== "object") return "Invalid edit context";
  if (
    typeof op.context.before !== "string" ||
    typeof op.context.after !== "string" ||
    !Number.isSafeInteger(op.context.offset) ||
    op.context.offset < 0 ||
    op.context.before.length > SHARED_DOC_CONTEXT_MAX ||
    op.context.after.length > SHARED_DOC_CONTEXT_MAX
  ) {
    return "Invalid edit context";
  }
  if (!Number.isSafeInteger(op.from) || !Number.isSafeInteger(op.to) || op.from < 0 || op.to < op.from) {
    return "Invalid edit offsets";
  }
  if (typeof op.insert !== "string" || op.insert.length > SHARED_DOC_INSERT_MAX) {
    return "Oversized document edit";
  }
  if (op.undoGroup !== undefined) {
    if (
      !isDocEpoch(op.undoGroup.groupId) ||
      typeof op.undoGroup.before !== "string" ||
      typeof op.undoGroup.after !== "string" ||
      op.undoGroup.before.length > SHARED_DOC_TEXT_MAX ||
      op.undoGroup.after.length > SHARED_DOC_TEXT_MAX
    ) {
      return "Invalid undo group";
    }
  }
  return null;
}

/** Host-side rebase + apply: validates, locates context, then expands into atoms. */
export function hostApplySharedDocOp(
  state: SharedDocAtoms,
  op: SharedDocOp,
  site: DocSiteIdentity,
): ApplyOpResult {
  const invalid = validateSharedDocOp(op, state.epoch);
  if (invalid !== null) return { ok: false, state, reason: "rejected", message: invalid };
  const rebased = rebaseOpOnAtoms(state, op);
  if (rebased === null) {
    return { ok: false, state, reason: "diverged", message: "Edit context no longer matches the accepted revision" };
  }
  return applyReplacement(
    state,
    rebased.from,
    rebased.to,
    op.insert,
    site,
    op.undoGroup?.groupId ?? null,
    { restoreGroupId: op.undoGroup?.groupId },
  );
}

/** Verifies the exact revision/hash/quote tuple before an explicit agent send. */
export function verifySharedDocSendSelection(
  revision: SharedDocRevision,
  selection: SharedDocSendSelection,
): { ok: true; quote: string } | { ok: false; reason: "diverged" | "rejected"; message: string } {
  if (selection.epoch !== revision.epoch || selection.revision !== revision.revision) {
    return { ok: false, reason: "diverged", message: "Shared document changed since selection" };
  }
  if (revision.hash !== sharedDocHash(revision.epoch, revision.revision, revision.text)) {
    return { ok: false, reason: "rejected", message: "Shared document hash mismatch" };
  }
  if (selection.hash !== revision.hash) {
    return { ok: false, reason: "rejected", message: "Selection does not match the accepted revision" };
  }
  if (
    !Number.isSafeInteger(selection.from) ||
    !Number.isSafeInteger(selection.to) ||
    selection.from < 0 ||
    selection.to < selection.from ||
    selection.to > revision.text.length
  ) {
    return { ok: false, reason: "rejected", message: "Invalid selection range" };
  }
  const quote = revision.text.slice(selection.from, selection.to);
  if (sharedDocSubstringHash(quote) !== selection.quoteHash) {
    return { ok: false, reason: "rejected", message: "Selection quote hash mismatch" };
  }
  if (quote.length > SHARED_DOC_QUOTE_MAX) {
    return { ok: false, reason: "rejected", message: "Selection exceeds the maximum excerpt length" };
  }
  if (selection.note !== undefined && selection.note.length > SHARED_DOC_NOTE_MAX) {
    return { ok: false, reason: "rejected", message: "Selection note is too long" };
  }
  return { ok: true, quote };
}
