import { describe, expect, it, vi } from "vitest";
import {
  GUEST_ALLOWED_EVENTS,
  GUEST_CONTROL_NOTIFIES,
  GUEST_PARTICIPANT_REQUEST_CHANNELS,
  GUEST_READ_CHANNELS,
  authorizeGuestChannelTable,
  effectiveTabCapabilities,
  isSharedDocChannel,
  projectStateForGuest,
  sanitizeGuestRpcCommand,
  type ChannelTableShape,
  type GuestSessionResolver,
  type NativeShareGuestAuth,
} from "./native-share";
import { CH } from "./backend-channels";
import type { BackendState, ProjectGroup, SessionSummary } from "./types";
import {
  DOC_PROSE,
  SHARED_DOC_TITLE_MAX,
  applyUndoEntry,
  atomsToText,
  emptyAtoms,
  hostApplySharedDocOp,
  makeOpContext,
  rebaseOp,
  sharedDocHash,
  sharedDocSubstringHash,
  verifySharedDocSendSelection,
  type DocSiteIdentity,
  type SharedDocAtoms,
  type SharedDocGrant,
  type SharedDocOp,
  type SharedDocRevision,
  type UndoEntry,
} from "./native-share-docs";

const EPOCH = "01234567-89ab-4cde-8123-456789abcdef";
const DOC_ID = `doc_${"a".repeat(32)}`;
const ALICE: DocSiteIdentity = {
  siteId: "guest-alice",
  author: { key: "guest-alice", name: "Alice", kind: "guest" },
};
const BOB: DocSiteIdentity = {
  siteId: "guest-bob",
  author: { key: "guest-bob", name: "Bob", kind: "guest" },
};

function makeOp(
  id: string,
  text: string,
  from: number,
  to: number,
  insert: string,
  epoch = EPOCH,
  undoGroup?: SharedDocOp["undoGroup"],
  baseRevision = 0,
): SharedDocOp {
  return {
    opId: id,
    epoch,
    baseRevision,
    context: makeOpContext(text, from, to),
    from,
    to,
    insert,
    ...(undoGroup ? { undoGroup } : {}),
  };
}

function apply(state: SharedDocAtoms, op: SharedDocOp, site: DocSiteIdentity) {
  const result = hostApplySharedDocOp(state, op, site);
  expect(result.ok).toBe(true);
  return result;
}

describe("shared doc CRDT merge", () => {
  it("converges byte-for-byte on concurrent same-paragraph inserts without dropping either opId", () => {
    const initial = emptyAtoms(EPOCH);
    const base = apply(initial, makeOp("11111111-89ab-4cde-8123-456789abcdef", "", 0, 0, "Hello world", EPOCH, undefined, 0), ALICE);
    const baseText = atomsToText(base.state);

    const aliceOp = makeOp("22222222-89ab-4cde-8123-456789abcdef", baseText, 5, 5, ", Alice", EPOCH, undefined, base.state.revision);
    const bobOp = makeOp("33333333-89ab-4cde-8123-456789abcdef", baseText, 11, 11, " from Bob", EPOCH, undefined, base.state.revision);
    expect(aliceOp.opId).not.toBe(bobOp.opId);

    const aliceFirst = apply(base.state, aliceOp, ALICE);
    const aliceFinal = apply(aliceFirst.state, bobOp, BOB);
    const bobFirst = apply(base.state, bobOp, BOB);
    const bobFinal = apply(bobFirst.state, aliceOp, ALICE);

    expect(aliceFinal.state.revision).toBe(3);
    expect(bobFinal.state.revision).toBe(3);
    expect(atomsToText(aliceFinal.state)).toBe(atomsToText(bobFinal.state));
    expect(atomsToText(aliceFinal.state)).toContain(", Alice");
    expect(atomsToText(aliceFinal.state)).toContain(" from Bob");
  });

  it("rebases an op whose baseRevision is behind without overwriting intervening edits", () => {
    const initial = apply(emptyAtoms(EPOCH), makeOp("11111111-89ab-4cde-8123-456789abcdef", "", 0, 0, "The quick brown fox", EPOCH, undefined, 0), ALICE).state;
    const behindText = atomsToText(initial);
    // Bounded context around the insertion point survives the earlier edit.
    const context = { before: "brown fox", after: "", offset: 10 };
    const op: SharedDocOp = {
      opId: "22222222-89ab-4cde-8123-456789abcdef",
      epoch: EPOCH,
      baseRevision: initial.revision,
      context,
      from: 10,
      to: 10,
      insert: " jumps",
    };
    const replaced = apply(initial, makeOp("33333333-89ab-4cde-8123-456789abcdef", behindText, 4, 9, "slow", EPOCH, undefined, initial.revision), BOB).state;
    expect(rebaseOp(atomsToText(replaced), op)).toEqual({ from: 18, to: 18 });
    const resent = { ...op, from: 18, to: 18, baseRevision: replaced.revision, context: makeOpContext(atomsToText(replaced), 18, 18) };
    const final = apply(replaced, resent, ALICE).state;
    expect(atomsToText(final)).toBe("The slow brown fox jumps");
  });

  it("rejects a diverged op whose context no longer exists", () => {
    const initial = apply(emptyAtoms(EPOCH), makeOp("11111111-89ab-4cde-8123-456789abcdef", "", 0, 0, "alpha beta", EPOCH, undefined, 0), ALICE).state;
    const state = apply(initial, makeOp("22222222-89ab-4cde-8123-456789abcdef", "alpha beta", 0, 11, "gamma", EPOCH, undefined, initial.revision), BOB).state;
    const stale = makeOp("33333333-89ab-4cde-8123-456789abcdef", "alpha beta", 5, 5, "!", EPOCH, undefined, initial.revision);
    const result = hostApplySharedDocOp(state, stale, ALICE);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("diverged");
    expect(atomsToText(state)).toBe("gamma");
  });

  it("keeps per-author undo strictly to that author's atoms", () => {
    const before = "123";
    const initial = apply(emptyAtoms(EPOCH), makeOp("11111111-89ab-4cde-8123-456789abcdef", "", 0, 0, before), ALICE).state;
    const groupId = "aaaaaaaa-89ab-4cde-8123-456789abcdef";
    const aliceEdit = makeOp(
      "22222222-89ab-4cde-8123-456789abcdef",
      before,
      1,
      2,
      "X",
      EPOCH,
      { groupId, before: "123", after: "3" },
      initial.revision,
    );
    const aliceResult = apply(initial, aliceEdit, ALICE);
    const afterAlice = aliceResult.state;
    const bobEdit = makeOp(
      "33333333-89ab-4cde-8123-456789abcdef",
      atomsToText(afterAlice),
      3,
      3,
      "Y",
      EPOCH,
      undefined,
      afterAlice.revision,
    );
    const state = apply(afterAlice, bobEdit, BOB).state;
    expect(atomsToText(state)).toBe("1X3Y");

    const entry: UndoEntry = {
      groupId,
      authorKey: ALICE.author.key,
      insertedIds: aliceResult.insertedIds ?? [],
      deletedIds: aliceResult.deletedIds ?? [],
    };
    const undone = applyUndoEntry(state, entry, "undo", ALICE);
    expect(undone.ok).toBe(true);
    expect(atomsToText(undone.state)).toBe("123Y");
    const redone = applyUndoEntry(undone.state, entry, "redo", ALICE);
    expect(redone.ok).toBe(true);
    expect(atomsToText(redone.state)).toBe("1X3Y");
  });

  it("undoes a deletion by restoring only the author's own tombstones", () => {
    const initial = apply(emptyAtoms(EPOCH), makeOp("11111111-89ab-4cde-8123-456789abcdef", "", 0, 0, "hello"), ALICE).state;
    const groupId = "aaaaaaaa-89ab-4cde-8123-456789abcdef";
    const del = apply(initial, makeOp(
      "22222222-89ab-4cde-8123-456789abcdef",
      "hello",
      1,
      4,
      "",
      EPOCH,
      { groupId, before: "h", after: "o" },
      initial.revision,
    ), BOB);
    expect(atomsToText(del.state)).toBe("ho");
    const entry: UndoEntry = {
      groupId,
      authorKey: BOB.author.key,
      insertedIds: del.insertedIds ?? [],
      deletedIds: del.deletedIds ?? [],
    };
    expect(atomsToText(applyUndoEntry(del.state, entry, "undo", BOB).state)).toBe("hello");
  });
});

describe("shared doc send selection", () => {
  it("verifies exact revision, hash, and quoteHash and rejects tampering", () => {
    const text = "# Notes\nSelected excerpt";
    const revision: SharedDocRevision = {
      docId: DOC_ID,
      epoch: EPOCH,
      revision: 3,
      text,
      hash: sharedDocHash(EPOCH, 3, text),
      saved: true,
      updatedBy: ALICE.author,
      updatedAtMs: 1000,
    };
    const quote = text.slice(8);
    const selection = {
      docId: DOC_ID,
      epoch: EPOCH,
      revision: 3,
      hash: revision.hash,
      from: 8,
      to: text.length,
      quoteHash: sharedDocSubstringHash(quote),
    };
    expect(verifySharedDocSendSelection(revision, selection)).toEqual({ ok: true, quote });
    for (const patch of [
      { revision: 2 },
      { hash: "b".repeat(64) },
      { quoteHash: "c".repeat(64) },
      { from: 7 },
    ]) {
      expect(verifySharedDocSendSelection(revision, { ...selection, ...patch }).ok).toBe(false);
    }
  });
});

describe("shared doc allowlists and guest gate", () => {
  const GUEST: NativeShareGuestAuth = {
    kind: "guest",
    guestId: "g-1",
    shareId: "s-1",
    tabId: "tab-shared",
    role: "participant",
    displayName: "Alex",
    hostLabel: "workstation",
    credentialDigest: "deadbeef",
  };
  const ELIGIBLE: GuestSessionResolver = (tabId) =>
    tabId === "tab-shared"
      ? { live: true, owned: true, local: true, private: false, chat: false, mode: "rpc" }
      : null;
  const READ_GRANT: SharedDocGrant = { docId: DOC_ID, tabId: "tab-shared", title: "Notes", access: "read" };
  const EDIT_GRANT: SharedDocGrant = { ...READ_GRANT, access: "edit" };

  it("declares only CH channels and recognizes the doc family", () => {
    const known = new Set(Object.values(CH));
    for (const set of [GUEST_READ_CHANNELS, GUEST_PARTICIPANT_REQUEST_CHANNELS, GUEST_CONTROL_NOTIFIES, GUEST_ALLOWED_EVENTS]) {
      for (const ch of set) expect(known.has(ch as never)).toBe(true);
    }
    expect(isSharedDocChannel(CH.sharedDocApply)).toBe(true);
    expect(isSharedDocChannel(CH.nativeShareGetReview)).toBe(false);
    expect(effectiveTabCapabilities(GUEST, "tab-shared", ELIGIBLE)).toContain("edit_shared_content");
  });

  it("projects only the caller's grants without text or paths", () => {
    const session = {
      tabId: "tab-shared",
      sessionId: "s-1",
      lineageDir: "/host/private/lineage",
      projectCwd: "/host/private/project",
      worktree: null,
      title: "Shared tab",
      mode: "rpc",
    } as unknown as SessionSummary;
    const backend: BackendState = {
      projects: [{ project: { name: "Project" }, sessions: [session] } as unknown as ProjectGroup],
    } as unknown as BackendState;
    const state = projectStateForGuest(backend, GUEST, () => [READ_GRANT]);
    const grants = (state as BackendState & { sharedDocGrants?: SharedDocGrant[] }).sharedDocGrants;
    expect(grants).toEqual([READ_GRANT]);
    expect(JSON.stringify(state)).not.toContain("/home/");
  });

  it("admits only fixed shared-doc prose plus validated selection in sanitizeGuestRpcCommand", () => {
    const selection = {
      docId: DOC_ID,
      epoch: EPOCH,
      revision: 1,
      hash: "a".repeat(64),
      from: 0,
      to: 4,
      quoteHash: "b".repeat(64),
    };
    const frame = {
      type: "prompt",
      id: "req",
      message: DOC_PROSE,
      streamingBehavior: "followUp",
      sharedDocSelection: selection,
    };
    const sanitize = (cmd: unknown) => sanitizeGuestRpcCommand(cmd, "participant", "Alex", "guest");
    expect(sanitize(sanitize(frame))).toEqual(frame);
    expect(sanitizeGuestRpcCommand(frame, "viewer")).toBeNull();
    for (const patch of [
      { message: "custom" },
      { streamingBehavior: "steer" },
      { sharedDocSelection: { ...selection, quoteHash: "BAD" } },
      { sharedDocSelection: { ...selection, revision: -1 } },
      { note: "injected" },
    ]) {
      expect(sanitize({ ...frame, ...patch })).toBeNull();
    }
  });

  it("enforces per-doc grants at the channel wrapper for read, edit, and presence", () => {
    const applied = vi.fn(() => ({ ok: true }));
    const synced = vi.fn(() => ({ ok: true }));
    const presence = vi.fn();
    const table: ChannelTableShape = {
      request: {
        "shared-doc:sync": synced,
        "shared-doc:apply": applied,
      },
      notify: { "shared-doc:presence": presence },
    };
    const viewer: NativeShareGuestAuth = { ...GUEST, role: "viewer" };
    const guarded = authorizeGuestChannelTable(
      table,
      () => viewer,
      ELIGIBLE,
      undefined,
      () => [READ_GRANT],
    ) as unknown as { request: Record<string, (...args: unknown[]) => unknown>; notify: Record<string, (...args: unknown[]) => void> };
    expect(guarded.request["shared-doc:sync"]!("tab-shared", DOC_ID, { sinceRevision: 0 })).toEqual({ ok: true });
    expect(() => guarded.request["shared-doc:apply"]!("tab-shared", DOC_ID, {})).toThrow("Forbidden");
    expect(synced).toHaveBeenCalledTimes(1);
    expect(applied).not.toHaveBeenCalled();

    let grants: readonly SharedDocGrant[] = [READ_GRANT];
    const guardedEdit = authorizeGuestChannelTable(
      table,
      () => GUEST,
      ELIGIBLE,
      undefined,
      () => grants,
    ) as unknown as { request: Record<string, (...args: unknown[]) => unknown>; notify: Record<string, (...args: unknown[]) => void> };
    expect(() => guardedEdit.request["shared-doc:apply"]!("tab-shared", DOC_ID, {})).toThrow("Forbidden");
    grants = [EDIT_GRANT];
    expect(guardedEdit.request["shared-doc:apply"]!("tab-shared", DOC_ID, {})).toEqual({ ok: true });
    expect(() => guardedEdit.request["shared-doc:apply"]!("tab-shared", `doc_${"b".repeat(32)}`, {})).toThrow("Forbidden");
    guardedEdit.notify["shared-doc:presence"]!("tab-shared", DOC_ID, {
      author: { key: "g-1", name: "Alex", kind: "guest" },
      anchor: 0,
      head: 0,
      hidePresence: true,
    });
    expect(presence).not.toHaveBeenCalled();
    grants = [];
    expect(() => guardedEdit.request["shared-doc:apply"]!("tab-shared", DOC_ID, {})).toThrow("Forbidden");
  });
});

describe("shared doc title bounds", () => {
  it("exposes a 120-character title bound", () => {
    expect(SHARED_DOC_TITLE_MAX).toBe(120);
  });
});
