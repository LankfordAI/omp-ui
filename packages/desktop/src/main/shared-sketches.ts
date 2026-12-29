/**
 * The host's shared sketches (ADR-0117). Each sheet is one JSON file, and its
 * background picture is a second file that is written once. Nothing is read
 * from disk until a session asks. `authorize` checks access on every call.
 */
import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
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
import { writeTextAtomic } from "@omp-ui/core/atomic-write";
import type { DocAuthor } from "@omp-ui/core/native-share-docs";
import {
  applySharedSketchOp,
  SHARED_SKETCH_MAX_PER_SESSION,
  type SharedSketchAck,
  type SharedSketchEdit,
  type SharedSketchEvent,
  type SharedSketchId,
  type SharedSketchLive,
  type SharedSketchSnapshot,
  type SharedSketchSummary,
} from "@omp-ui/core/native-share-sketches";
import type { SketchDoc } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";
import type { RemoteAuthContext } from "@omp-ui/server";

const SAVE_DELAY_MS = 1_000;
/** Remembered edits per sheet, so one sent twice after a dropped connection counts once. */
const MAX_RECEIPTS = 1_000;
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
}

interface SheetFile {
  readonly version: 1;
  readonly sketchId: SharedSketchId;
  readonly tabId: string;
  readonly instanceId: string | null;
  readonly number: number;
  readonly title?: string;
  readonly revision: number;
  readonly baseMimeType: string | null;
  readonly doc: SketchDoc;
}

const sheetFileCodec = objectOf<SheetFile>({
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

interface Sheet {
  file: SheetFile;
  readonly epoch: string;
  readonly receipts: Map<string, number>;
}

export class SharedSketches {
  /** Null until the first call that needs the sheets. */
  #sheets: Map<SharedSketchId, Sheet> | null = null;
  readonly #dirty = new Set<Sheet>();
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  #pointers = { second: 0, counts: new Map<string, number>() };

  constructor(private readonly deps: SharedSketchesDeps) {}

  list(auth: RemoteAuthContext | null, tabId: string): SharedSketchSummary[] {
    this.deps.authorize(auth, tabId, "read");
    return this.#ofTab(tabId).map(({ sketchId, number, title }) =>
      title === undefined ? { sketchId, tabId, number } : { sketchId, tabId, number, title },
    );
  }

  open(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId): SharedSketchSnapshot {
    this.deps.authorize(auth, tabId, "read");
    const { file, epoch } = this.#sheet(tabId, sketchId);
    const { number, title, revision, baseMimeType, doc } = file;
    return {
      sketchId,
      tabId,
      number,
      ...(title === undefined ? {} : { title }),
      epoch,
      revision,
      hasBase: baseMimeType !== null,
      ...doc,
    };
  }

  base(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId): ImageAttachment | null {
    this.deps.authorize(auth, tabId, "read");
    const { baseMimeType } = this.#sheet(tabId, sketchId).file;
    if (baseMimeType === null) return null;
    return { type: "image", mimeType: baseMimeType, data: fs.readFileSync(this.#path(sketchId, "base"), "utf8") };
  }

  create(
    auth: RemoteAuthContext | null,
    tabId: string,
    size: Pick<SketchDoc, "width" | "height">,
    base: ImageAttachment | null,
  ): SharedSketchSummary {
    this.deps.authorize(auth, tabId, "host");
    const others = this.#ofTab(tabId);
    if (others.length >= SHARED_SKETCH_MAX_PER_SESSION) {
      throw new Error(`A session can hold ${SHARED_SKETCH_MAX_PER_SESSION} shared sketches. Remove one first.`);
    }
    const sketchId = `sk_${randomBytes(16).toString("hex")}`;
    const number = (others.at(-1)?.number ?? 0) + 1;
    const file: SheetFile = {
      version: 1,
      sketchId,
      tabId,
      instanceId: this.deps.ownerOf(tabId),
      number,
      revision: 0,
      baseMimeType: base?.mimeType ?? null,
      doc: { ...size, items: [] },
    };
    fs.mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    if (base !== null) writeTextAtomic(this.#path(sketchId, "base"), base.data, 0o600);
    this.#save(file);
    this.#all().set(sketchId, { file, epoch: randomUUID(), receipts: new Map() });
    this.deps.onListChanged(tabId);
    return { sketchId, tabId, number };
  }

  rename(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId, title: string): void {
    this.deps.authorize(auth, tabId, "host");
    const sheet = this.#sheet(tabId, sketchId);
    const nextFile: SheetFile = { ...sheet.file, title };
    this.#save(nextFile);
    this.#dirty.delete(sheet);
    sheet.file = nextFile;
    this.deps.onListChanged(tabId);
  }

  remove(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId): void {
    this.deps.authorize(auth, tabId, "host");
    this.#delete(this.#sheet(tabId, sketchId));
  }

  edit(
    auth: RemoteAuthContext | null,
    tabId: string,
    sketchId: SharedSketchId,
    { opId, op }: SharedSketchEdit,
  ): SharedSketchAck {
    const author = this.deps.authorize(auth, tabId, "edit");
    const sheet = this.#sheet(tabId, sketchId);
    const { epoch, receipts } = sheet;
    const receipt = `${author.key}\0${opId}`;
    const seen = receipts.get(receipt);
    if (seen !== undefined) return { epoch, revision: seen };
    const doc = applySharedSketchOp(sheet.file.doc, op);
    const changed = doc !== sheet.file.doc;
    if (changed) sheet.file = { ...sheet.file, doc, revision: sheet.file.revision + 1 };
    const { revision } = sheet.file;
    receipts.set(receipt, revision);
    if (receipts.size > MAX_RECEIPTS) receipts.delete(receipts.keys().next().value!);
    if (changed) {
      this.#dirty.add(sheet);
      this.#saveTimer ??= setTimeout(() => this.flush(), SAVE_DELAY_MS);
      this.deps.onEdited(tabId, sketchId, { epoch, revision, opId, op });
    }
    return { epoch, revision };
  }

  pointer(auth: RemoteAuthContext | null, tabId: string, sketchId: SharedSketchId, live: SharedSketchLive | null): void {
    let author: DocAuthor;
    try {
      author = this.deps.authorize(auth, tabId, "edit");
      this.#sheet(tabId, sketchId);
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
    for (const sheet of [...(this.#sheets?.values() ?? [])]) {
      if (!this.deps.sessionExists(sheet.file.tabId, sheet.file.instanceId)) this.#delete(sheet);
    }
  }

  /** Multiplayer was turned off in Settings, which deletes everything shared. */
  clear(): void {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    this.#dirty.clear();
    this.#sheets = null;
    fs.rmSync(this.deps.dir, { recursive: true, force: true });
  }

  /** Writes unsaved edits now. A sheet that cannot be written is tried again after its next edit. */
  flush(): void {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    for (const sheet of this.#dirty) {
      try {
        this.#save(sheet.file);
        this.#dirty.delete(sheet);
      } catch (error) {
        console.error(`[shared-sketches] could not save: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  #all(): Map<SharedSketchId, Sheet> {
    if (this.#sheets !== null) return this.#sheets;
    this.#sheets = new Map();
    const { dir } = this.deps;
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!name.endsWith(".json")) continue;
      try {
        const file = sheetFileCodec.decode(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")), name);
        this.#sheets.set(file.sketchId, { file, epoch: randomUUID(), receipts: new Map() });
      } catch (error) {
        // The file stays, so a newer version of the app can still read it.
        console.error(`[shared-sketches] skipped ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return this.#sheets;
  }

  #ofTab(tabId: string): SheetFile[] {
    return [...this.#all().values()]
      .map((sheet) => sheet.file)
      .filter((file) => file.tabId === tabId)
      .sort((a, b) => a.number - b.number);
  }

  #sheet(tabId: string, sketchId: SharedSketchId): Sheet {
    const sheet = this.#all().get(sketchId);
    if (sheet === undefined || sheet.file.tabId !== tabId) throw new Error("This sketch was removed.");
    return sheet;
  }

  #delete(sheet: Sheet): void {
    const { sketchId, tabId } = sheet.file;
    this.#sheets?.delete(sketchId);
    this.#dirty.delete(sheet);
    fs.rmSync(this.#path(sketchId, "json"), { force: true });
    fs.rmSync(this.#path(sketchId, "base"), { force: true });
    this.deps.onListChanged(tabId);
  }

  #save(file: SheetFile): void {
    writeTextAtomic(this.#path(file.sketchId, "json"), JSON.stringify(file), 0o600);
  }

  #path(sketchId: SharedSketchId, extension: "json" | "base"): string {
    return path.join(this.deps.dir, `${sketchId}.${extension}`);
  }
}
