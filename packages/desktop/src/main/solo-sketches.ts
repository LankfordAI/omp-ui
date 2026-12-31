/**
 * Host store for "You + agent" (solo) canvases.
 * Separate from SharedSketches (ADR-0117): local owner only, never exposed to
 * Multiplayer guests, with per-author bounded undo/redo history and strict
 * epoch/revision preconditions for agent mutations.
 */
import { randomBytes } from "node:crypto";
import {
  lit,
  nullable,
  objectOf,
  optional,
  sharedSketchTitleCodec,
  soloSketchDocCodec,
  soloSketchIdCodec,
  str,
  wholeNumberCodec,
} from "@omp-ui/core";
import { BLANK_SKETCH, nextSketchZ, type SketchDoc, type SketchItem } from "@omp-ui/core/sketch";
import {
  buildSketchHistoryEntry,
  createSketchHistory,
  isSketchDeltaNoOp,
  pushSketchHistory,
  redoSketchHistory,
  sketchItemsEqual,
  undoSketchHistory,
  type SketchDelta,
  type SketchHistoryStack,
} from "@omp-ui/core/sketch-delta";
import {
  applySoloDelta,
  assertSoloSketchLimits,
  isSoloSketchId,
  SOLO_SKETCH_MAX_PER_TAB,
  type SoloSketchEditResult,
  type SoloSketchEvent,
  type SoloSketchId,
  type SoloSketchOwnerEdit,
  type SoloSketchSaveState,
  type SoloSketchSnapshot,
  type SoloSketchSummary,
} from "@omp-ui/core/solo-sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import type { RemoteAuthContext } from "@omp-ui/server";
import {
  CanvasEditError,
  freshMarkId,
  hashInput,
  planAgentStep,
  toCanvasEditError,
  validateItemInDoc,
  type AgentCanvasStore,
  type AgentEdit,
  type AgentEditTarget,
  type AgentMutationResult,
} from "./agent-canvas-edits";
import { OrderedSketchStore, type OrderedSketchFile } from "./ordered-sketch-store";

export interface SoloSketchesDeps {
  readonly dir: string;
  /** True only when `tabId` is a local, owner-owned registry record. */
  isLocalOwnerTab(tabId: string): boolean;
  /** False when `tabId` is known not to exist in the local registry (for first-load orphan cleanup). */
  sessionExists(tabId: string): boolean;
  onEdited(tabId: string, sketchId: SoloSketchId, event: SoloSketchEvent): void;
  onListChanged(tabId: string): void;
  onSave?(tabId: string, sketchId: SoloSketchId, state: SoloSketchSaveState): void;
}

interface SoloSheetExtra {
  ownerHistory: SketchHistoryStack;
  agentHistory: SketchHistoryStack;
}

interface SoloReceipt {
  readonly inputHash: string;
  readonly result: unknown;
}

const soloSheetFileCodec = objectOf<OrderedSketchFile<SoloSketchId>>({
  version: lit(1),
  sketchId: soloSketchIdCodec,
  tabId: str(),
  instanceId: lit(null),
  number: wholeNumberCodec,
  title: optional(sharedSketchTitleCodec),
  revision: wholeNumberCodec,
  baseMimeType: nullable(str()),
  doc: soloSketchDocCodec,
});

export class SoloSketches implements AgentCanvasStore {
  readonly #store: OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>;
  readonly #createReceipts = new Map<string, { inputHash: string; summary: SoloSketchSummary }>();

  constructor(private readonly deps: SoloSketchesDeps) {
    this.#store = new OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>({
      dir: deps.dir,
      logPrefix: "solo-sketches",
      maxPerTab: SOLO_SKETCH_MAX_PER_TAB,
      createId: () => `sa_${randomBytes(16).toString("hex")}`,
      isId: isSoloSketchId,
      decodeFile: (raw, filename) => {
        const file = soloSheetFileCodec.decode(raw, filename);
        assertSoloSketchLimits(file.doc);
        const ids = new Set<string>();
        for (let i = 0; i < file.doc.items.length; i += 1) {
          const item = file.doc.items[i]!;
          if (ids.has(item.id)) throw new Error(`Duplicate item id '${item.id}' in ${filename}`);
          ids.add(item.id);
          if (i > 0) {
            const prev = file.doc.items[i - 1]!;
            if (prev.z > item.z || (prev.z === item.z && prev.id > item.id)) {
              throw new Error(`Unsorted items in ${filename}`);
            }
          }
        }
        return file;
      },
      initExtra: () => ({
        ownerHistory: createSketchHistory(),
        agentHistory: createSketchHistory(),
      }),
      onListChanged: (tabId) => deps.onListChanged(tabId),
      onSave: (tabId, sketchId, state) => deps.onSave?.(tabId, sketchId, state),
      shouldKeepOnLoad: (file) => deps.sessionExists(file.tabId),
    });
  }

  #assertOwner(auth: RemoteAuthContext | null, tabId: string): void {
    if (auth !== null && auth.kind === "guest") {
      throw new CanvasEditError("forbidden", "Forbidden");
    }
    if (!this.deps.isLocalOwnerTab(tabId)) {
      throw new CanvasEditError("forbidden", "You + agent canvases are only available on local desktop sessions.");
    }
  }

  #summaryOf(sheet: ReturnType<OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>["getSheet"]>): SoloSketchSummary {
    const { sketchId, tabId, number, title, revision } = sheet.file;
    return {
      tabId,
      sketchId,
      number,
      ...(title !== undefined ? { title } : {}),
      epoch: sheet.epoch,
      revision,
    };
  }

  #snapshotOf(sheet: ReturnType<OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>["getSheet"]>): SoloSketchSnapshot {
    const { file, epoch, extra } = sheet;
    const { sketchId, tabId, number, title, revision, baseMimeType, doc } = file;
    return {
      tabId,
      sketchId,
      number,
      ...(title !== undefined ? { title } : {}),
      epoch,
      revision,
      hasBase: baseMimeType !== null,
      save: this.#store.saveState(sheet),
      canUndo: extra.ownerHistory.undo.length > 0,
      canRedo: extra.ownerHistory.redo.length > 0,
      ...doc,
    };
  }

  // ── Owner API ───────────────────────────────────────────────────────────

  list(auth: RemoteAuthContext | null, tabId: string): SoloSketchSummary[] {
    this.#assertOwner(auth, tabId);
    return this.#store.ofTab(tabId).map((sheet) => this.#summaryOf(sheet));
  }

  open(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): SoloSketchSnapshot {
    this.#assertOwner(auth, tabId);
    return this.#snapshotOf(this.#store.getSheet(tabId, sketchId));
  }

  base(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): ImageAttachment | null {
    this.#assertOwner(auth, tabId);
    return this.#store.readBase(tabId, sketchId);
  }

  create(
    auth: RemoteAuthContext | null,
    tabId: string,
    doc: SketchDoc,
    base: ImageAttachment | null,
    title: string | null,
  ): SoloSketchSummary {
    this.#assertOwner(auth, tabId);
    assertSoloSketchLimits(doc);
    // Assign fresh IDs and consecutive z so copied private marks are independent.
    const items: SketchItem[] = doc.items.map((item, idx) => ({
      ...item,
      id: freshMarkId(),
      z: idx,
    }));
    const cleanDoc: SketchDoc = { width: doc.width, height: doc.height, items };
    const sheet = this.#store.create(tabId, null, cleanDoc, base, title ?? undefined);
    return this.#summaryOf(sheet);
  }

  rename(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId, title: string): void {
    this.#assertOwner(auth, tabId);
    this.#store.rename(tabId, sketchId, title);
  }

  remove(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): void {
    this.#assertOwner(auth, tabId);
    this.#store.remove(tabId, sketchId);
  }

  retrySave(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): SoloSketchSaveState {
    this.#assertOwner(auth, tabId);
    return this.#store.retrySave(tabId, sketchId);
  }

  ownerEdit(
    auth: RemoteAuthContext | null,
    tabId: string,
    sketchId: SoloSketchId,
    edit: SoloSketchOwnerEdit,
  ): SoloSketchEditResult {
    this.#assertOwner(auth, tabId);
    const inputHash = hashInput(edit.op);
    return this.#store.commit(tabId, sketchId, "owner", edit.opId, ({ sheet, seen }) => {
      if (seen !== undefined) {
        if (seen.inputHash !== inputHash) {
          throw new CanvasEditError("conflict", "Operation ID reused with different input.");
        }
        return { result: seen.result as SoloSketchEditResult };
      }
      if (edit.epoch !== sheet.epoch) {
        throw new CanvasEditError("stale", "Canvas epoch changed; reload the sheet before editing.", {
          epoch: sheet.epoch,
          revision: sheet.file.revision,
        });
      }

      const currentDoc = sheet.file.doc;
      let delta: SketchDelta;
      let nextOwnerHistory = sheet.extra.ownerHistory;
      let skippedConflicts: number | undefined;

      switch (edit.op.type) {
        case "add": {
          const baseZ = nextSketchZ(currentDoc);
          const rebased = edit.op.items.map((item, idx) => {
            const nextItem = { ...item, z: baseZ + idx };
            validateItemInDoc(currentDoc, nextItem, `items[${idx}]`);
            return nextItem;
          });
          delta = { remove: [], put: rebased };
          const entry = buildSketchHistoryEntry(currentDoc, delta);
          nextOwnerHistory = pushSketchHistory(sheet.extra.ownerHistory, entry);
          break;
        }
        case "remove": {
          const byId = new Map(currentDoc.items.map((item) => [item.id, item]));
          const removeIds: string[] = [];
          for (const expected of edit.op.items) {
            const actual = byId.get(expected.id);
            // Ignore host-rebased z so an erase queued behind a rebased owner add still matches.
            if (!actual || !sketchItemsEqual({ ...actual, z: expected.z }, expected)) {
              throw new CanvasEditError(
                "conflict",
                "Target mark changed since you saw it; reload before erasing.",
                { epoch: sheet.epoch, revision: sheet.file.revision },
              );
            }
            removeIds.push(expected.id);
          }
          delta = { remove: removeIds, put: [] };
          const entry = buildSketchHistoryEntry(currentDoc, delta);
          nextOwnerHistory = pushSketchHistory(sheet.extra.ownerHistory, entry);
          break;
        }
        case "undo": {
          const step = undoSketchHistory(currentDoc, sheet.extra.ownerHistory);
          nextOwnerHistory = step.stack;
          skippedConflicts = step.skippedConflicts;
          if (!step.delta) {
            sheet.extra.ownerHistory = nextOwnerHistory;
            const res: SoloSketchEditResult = {
              epoch: sheet.epoch,
              revision: sheet.file.revision,
              canUndo: nextOwnerHistory.undo.length > 0,
              canRedo: nextOwnerHistory.redo.length > 0,
              ...(skippedConflicts > 0 ? { skippedConflicts } : {}),
            };
            return { receipt: { inputHash, result: res }, result: res };
          }
          delta = step.delta;
          break;
        }
        case "redo": {
          const step = redoSketchHistory(currentDoc, sheet.extra.ownerHistory);
          nextOwnerHistory = step.stack;
          skippedConflicts = step.skippedConflicts;
          if (!step.delta) {
            sheet.extra.ownerHistory = nextOwnerHistory;
            const res: SoloSketchEditResult = {
              epoch: sheet.epoch,
              revision: sheet.file.revision,
              canUndo: nextOwnerHistory.undo.length > 0,
              canRedo: nextOwnerHistory.redo.length > 0,
              ...(skippedConflicts > 0 ? { skippedConflicts } : {}),
            };
            return { receipt: { inputHash, result: res }, result: res };
          }
          delta = step.delta;
          break;
        }
      }

      if (isSketchDeltaNoOp(currentDoc, delta)) {
        const res: SoloSketchEditResult = {
          epoch: sheet.epoch,
          revision: sheet.file.revision,
          canUndo: sheet.extra.ownerHistory.undo.length > 0,
          canRedo: sheet.extra.ownerHistory.redo.length > 0,
        };
        return { receipt: { inputHash, result: res }, result: res };
      }

      const nextDoc = applySoloDelta(currentDoc, delta);
      sheet.extra.ownerHistory = nextOwnerHistory;
      const revision = sheet.file.revision + 1;
      const canUndo = nextOwnerHistory.undo.length > 0;
      const canRedo = nextOwnerHistory.redo.length > 0;
      const result: SoloSketchEditResult = {
        epoch: sheet.epoch,
        revision,
        canUndo,
        canRedo,
        ...(skippedConflicts && skippedConflicts > 0 ? { skippedConflicts } : {}),
      };
      return {
        doc: nextDoc,
        changed: true,
        receipt: { inputHash, result },
        result,
        afterCommit: () =>
          this.deps.onEdited(tabId, sketchId, {
            epoch: sheet.epoch,
            revision,
            opId: edit.opId,
            author: "owner",
            delta,
            canUndo,
            canRedo,
          }),
      };
    });
  }

  // ── Agent API (called by canvas-tools.ts after grant check) ────────

  listForAgent(tabId: string): SoloSketchSummary[] {
    return this.#store.ofTab(tabId).map((sheet) => this.#summaryOf(sheet));
  }

  openForAgent(tabId: string, sketchId: SoloSketchId): SoloSketchSnapshot {
    try {
      return this.#snapshotOf(this.#store.getSheet(tabId, sketchId));
    } catch (error) {
      throw toCanvasEditError(error);
    }
  }

  baseForAgent(tabId: string, sketchId: SoloSketchId): ImageAttachment | null {
    this.openForAgent(tabId, sketchId);
    return this.#store.readBase(tabId, sketchId);
  }

  createForAgent(tabId: string, grantKey: string, opId: string, title: string): SoloSketchSummary {
    const receiptKey = `${grantKey}\0${opId}`;
    const inputHash = hashInput({ title });
    const seen = this.#createReceipts.get(receiptKey);
    if (seen) {
      if (seen.inputHash !== inputHash) {
        throw new CanvasEditError("conflict", "Create operation ID reused with different title.");
      }
      return seen.summary;
    }
    try {
      const sheet = this.#store.create(
        tabId,
        null,
        { width: BLANK_SKETCH.width, height: BLANK_SKETCH.height, items: [] },
        null,
        title,
      );
      const summary = this.#summaryOf(sheet);
      this.#createReceipts.set(receiptKey, { inputHash, summary });
      if (this.#createReceipts.size > 1_000) {
        this.#createReceipts.delete(this.#createReceipts.keys().next().value!);
      }
      return summary;
    } catch (error) {
      if (error instanceof Error && error.message.includes("at most")) {
        throw new CanvasEditError("full", error.message);
      }
      throw error;
    }
  }

  agentEdit(target: AgentEditTarget, edit: AgentEdit): AgentMutationResult {
    return this.#agentCommit(target, edit);
  }

  agentHistory(target: AgentEditTarget, direction: "undo" | "redo"): AgentMutationResult {
    return this.#agentCommit(target, direction);
  }

  #agentCommit(
    { tabId, sketchId, runtimeKey, opId, stamp }: AgentEditTarget,
    input: AgentEdit | "undo" | "redo",
  ): AgentMutationResult {
    const inputHash = hashInput({ input, stamp });
    try {
      return this.#store.commit(tabId, sketchId, `agent:${runtimeKey}`, opId, ({ sheet, seen }) => {
        if (seen !== undefined) {
          if (seen.inputHash !== inputHash) {
            throw new CanvasEditError("conflict", "Operation ID reused with different input.");
          }
          return { result: seen.result as AgentMutationResult };
        }
        const { epoch, extra, file } = sheet;
        if (stamp === null || stamp.epoch !== epoch || stamp.revision !== file.revision) {
          throw new CanvasEditError("stale", "Canvas changed since you last read it. Read or view again first.", {
            epoch,
            revision: file.revision,
          });
        }
        const { delta, ids, history, skippedConflicts } = planAgentStep(file.doc, extra.agentHistory, input);
        const doc = delta === null ? file.doc : applySoloDelta(file.doc, delta);
        const revision = delta === null ? file.revision : file.revision + 1;
        const result: AgentMutationResult = {
          epoch,
          revision,
          ids,
          ...(skippedConflicts === undefined ? {} : { skippedConflicts }),
        };
        extra.agentHistory = history;
        if (delta === null) return { receipt: { inputHash, result }, result };
        return {
          doc,
          changed: true,
          receipt: { inputHash, result },
          result,
          afterCommit: () =>
            this.deps.onEdited(tabId, sketchId, {
              epoch,
              revision,
              opId,
              author: "agent",
              delta,
              canUndo: extra.ownerHistory.undo.length > 0,
              canRedo: extra.ownerHistory.redo.length > 0,
            }),
        };
      });
    } catch (error) {
      throw toCanvasEditError(error);
    }
  }

  /** Clears the agent undo/redo stack on all open sheets for `tabId` (called on grant loss). */
  clearAgentHistory(tabId: string): void {
    for (const sheet of this.#store.ofTab(tabId)) {
      sheet.extra.agentHistory = createSketchHistory();
    }
  }

  /** Removes all solo sheets (including cold files) for a deleted tab. */
  removeTab(tabId: string): void {
    this.#store.removeTab(tabId);
  }

  /** Flushes dirty sheets to disk on shutdown. */
  flush(): void {
    this.#store.flush();
  }
}
