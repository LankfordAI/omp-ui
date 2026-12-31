/**
 * The host's shared sketches (ADR-0117). Each sheet is one JSON file, and its
 * background picture is a second file that is written once. Nothing is read
 * from disk until a session asks. `authorize` checks access on every call.
 */
import { randomBytes } from "node:crypto";
import {
  lit,
  nullable,
  objectOf,
  optional,
  sharedSketchIdCodec,
  sharedSketchTitleCodec,
  sketchDocCodec,
  str,
  wholeNumberCodec,
} from "@omp-ui/core";
import type { DocAuthor } from "@omp-ui/core/native-share-docs";
import {
  applySharedSketchOp,
  isSharedSketchId,
  SHARED_SKETCH_MAX_PER_SESSION,
  type SharedSketchAck,
  type SharedSketchEdit,
  type SharedSketchEvent,
  type SharedSketchId,
  type SharedSketchLive,
  type SharedSketchSaveState,
  type SharedSketchSnapshot,
  type SharedSketchSummary,
} from "@omp-ui/core/native-share-sketches";
import type { SketchDoc } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import type { RemoteAuthContext } from "@omp-ui/server";
import { OrderedSketchStore, type OrderedSketchFile } from "./ordered-sketch-store";

/** Pointer updates forwarded per person per second. The app sends at most 15. */
const MAX_POINTER_UPDATES = 40;

/** `host` is for the machine's owner only. */
export type SharedSketchAction = "read" | "edit" | "host";

export interface SharedSketchesDeps {
  dir: string;
  /** Who is calling. Throws "Forbidden" when they may not. */
  authorize(auth: RemoteAuthContext | null, tabId: string, action: SharedSketchAction): DocAuthor;
  /** The joined machine that owns the session, or null for this one. */
  ownerOf(tabId: string): string | null;
  /** False only when the session is known to be deleted. */
  sessionExists(tabId: string, instanceId: string | null): boolean;
  onEdited(tabId: string, sketchId: SharedSketchId, event: SharedSketchEvent): void;
  onListChanged(tabId: string): void;
  onPointer(tabId: string, sketchId: SharedSketchId, author: DocAuthor, live: SharedSketchLive | null): void;
  onSave?(tabId: string, sketchId: SharedSketchId, state: SharedSketchSaveState): void;
}

const sheetFileCodec = objectOf<OrderedSketchFile<SharedSketchId>>({
  version: lit(1),
  sketchId: sharedSketchIdCodec,
  tabId: str(),
  instanceId: nullable(str()),
  number: wholeNumberCodec,
  title: optional(sharedSketchTitleCodec),
  revision: wholeNumberCodec,
  baseMimeType: nullable(str()),
  doc: sketchDocCodec,
});

export class SharedSketches {
  readonly #store: OrderedSketchStore<SharedSketchId, number>;
  #pointers = { second: 0, counts: new Map<string, number>() };

  constructor(private readonly deps: SharedSketchesDeps) {
    this.#store = new OrderedSketchStore<SharedSketchId, number>({
      dir: deps.dir,
      logPrefix: "shared-sketches",
      maxPerTab: SHARED_SKETCH_MAX_PER_SESSION,
      createId: () => `sk_${randomBytes(16).toString("hex")}`,
      isId: isSharedSketchId,
      decodeFile: (raw, filename) => sheetFileCodec.decode(raw, filename),
      initExtra: () => undefined,
      onListChanged: (tabId) => deps.onListChanged(tabId),
      onSave: (tabId, sketchId, state) => deps.onSave?.(tabId, sketchId, state),
    });
  }

  list(auth: RemoteAuthContext | null, tabId: string): SharedSketchSummary[] {
    this.deps.authorize(auth, tabId, "read");
    return this.#store.ofTab(tabId).map(({ file: { sketchId, number, title } }) =>
      title === undefined ? { sketchId, tabId, number } : { sketchId, tabId, number, title },
    );
  }

  open(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId): SharedSketchSnapshot {
    this.deps.authorize(auth, tabId, "read");
    const sheet = this.#store.getSheet(tabId, sketchId);
    const { file, epoch } = sheet;
    const { number, title, revision, baseMimeType, doc } = file;
    return {
      sketchId,
      tabId,
      number,
      ...(title === undefined ? {} : { title }),
      epoch,
      revision,
      hasBase: baseMimeType !== null,
      save: this.#store.saveState(sheet),
      ...doc,
    };
  }

  base(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId): ImageAttachment | null {
    this.deps.authorize(auth, tabId, "read");
    return this.#store.readBase(tabId, sketchId);
  }

  create(
    auth: RemoteAuthContext | null,
    tabId: string,
    size: Pick<SketchDoc, "width" | "height">,
    base: ImageAttachment | null,
  ): SharedSketchSummary {
    this.deps.authorize(auth, tabId, "host");
    const sheet = this.#store.create(tabId, this.deps.ownerOf(tabId), { ...size, items: [] }, base);
    return { sketchId: sheet.file.sketchId, tabId, number: sheet.file.number };
  }

  rename(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId, title: string): void {
    this.deps.authorize(auth, tabId, "host");
    this.#store.rename(tabId, sketchId, title);
  }

  retrySave(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId): SharedSketchSaveState {
    this.deps.authorize(auth, tabId, "host");
    return this.#store.retrySave(tabId, sketchId);
  }

  remove(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId): void {
    this.deps.authorize(auth, tabId, "host");
    this.#store.remove(tabId, sketchId);
  }

  edit(
    auth: RemoteAuthContext | null,
    tabId: string,
    sketchId: SharedSketchId,
    { opId, op }: SharedSketchEdit,
  ): SharedSketchAck {
    const author = this.deps.authorize(auth, tabId, "edit");
    return this.#store.commit(tabId, sketchId, author.key, opId, ({ sheet, seen }) => {
      const { epoch } = sheet;
      if (seen !== undefined) {
        return { result: { epoch, revision: seen } };
      }
      const doc = applySharedSketchOp(sheet.file.doc, op);
      const changed = doc !== sheet.file.doc;
      const revision = changed ? sheet.file.revision + 1 : sheet.file.revision;
      return {
        doc,
        changed,
        receipt: revision,
        result: { epoch, revision },
        afterCommit: changed
          ? () => this.deps.onEdited(tabId, sketchId, { epoch, revision, opId, op })
          : undefined,
      };
    });
  }

  pointer(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId, live: SharedSketchLive | null): void {
    let author: DocAuthor;
    try {
      author = this.deps.authorize(auth, tabId, "edit");
      this.#store.getSheet(tabId, sketchId);
    } catch {
      return; // A notification has nobody to answer.
    }
    const second = Math.floor(Date.now() / 1_000);
    if (this.#pointers.second !== second) this.#pointers = { second, counts: new Map() };
    const count = (this.#pointers.counts.get(author.key) ?? 0) + 1;
    this.#pointers.counts.set(author.key, count);
    if (count <= MAX_POINTER_UPDATES) this.deps.onPointer(tabId, sketchId, author, live);
  }

  /** Deletes the sheets of deleted sessions. Runs after every state broadcast, so it never reads the disk. */
  sweep(): void {
    this.#store.sweepLoaded((tabId, instanceId) => this.deps.sessionExists(tabId, instanceId));
  }

  /** Permanent purge: removes all saved canvases and bases, throwing on disk failure. */
  clear(): void {
    this.#store.clear();
  }

  /** Strict inventory scan for purge preview: counts cold + dirty canvases, rejects unrecognized or orphan files. */
  inspectInventory(): { count: number; unsaved: number; tokens: string[] } {
    return this.#store.inspectInventory();
  }

  /** Writes unsaved edits now. A sheet that cannot be written is tried again after its next edit or Retry. */
  flush(): void {
    this.#store.flush();
  }
}
