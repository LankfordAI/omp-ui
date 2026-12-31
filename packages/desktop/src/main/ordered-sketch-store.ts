/**
 * Shared ordered sketch persistence core used by both `SharedSketches` (ADR-0117)
 * and `SoloSketches` ("You + agent"). Each instance owns its own directory, ID
 * validator/factory, file decoder, and emit callbacks.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { writeTextAtomic } from "@omp-ui/core/atomic-write";
import type { SharedSketchSaveState } from "@omp-ui/core/native-share-sketches";
import type { SketchDoc } from "@omp-ui/core/sketch";
import type { ImageAttachment } from "@omp-ui/core/types";

const SAVE_DELAY_MS = 1_000;
const DEFAULT_MAX_RECEIPTS = 1_000;

export interface OrderedSketchFile<TId extends string> {
  readonly version: 1;
  readonly sketchId: TId;
  readonly tabId: string;
  readonly instanceId: string | null;
  readonly number: number;
  readonly title?: string;
  readonly revision: number;
  readonly baseMimeType: string | null;
  readonly doc: SketchDoc;
}

export interface OrderedSketchSheet<TId extends string, TReceipt, TExtra> {
  file: OrderedSketchFile<TId>;
  readonly epoch: string;
  readonly receipts: Map<string, TReceipt>;
  savedRevision: number;
  failed: boolean;
  extra: TExtra;
}

export interface OrderedSketchStoreOptions<TId extends string, TReceipt, TExtra> {
  readonly dir: string;
  readonly logPrefix: string;
  readonly maxPerTab: number;
  readonly maxReceipts?: number;
  createId(): TId;
  isId(value: unknown): value is TId;
  decodeFile(raw: unknown, filename: string): OrderedSketchFile<TId>;
  initExtra(file: OrderedSketchFile<TId>): TExtra;
  onListChanged(tabId: string): void;
  onSave?(tabId: string, sketchId: TId, state: SharedSketchSaveState): void;
  /** Optional first-load orphan reconciliation: return false to remove a recognized orphan sheet + base. */
  shouldKeepOnLoad?(file: OrderedSketchFile<TId>): boolean;
}

export interface CommitPreparation<TReceipt, TResult> {
  readonly doc?: SketchDoc;
  readonly changed?: boolean;
  readonly receipt?: TReceipt;
  readonly result: TResult;
  readonly afterCommit?: () => void;
}

export class OrderedSketchStore<TId extends string, TReceipt, TExtra = undefined> {
  #sheets: Map<TId, OrderedSketchSheet<TId, TReceipt, TExtra>> | null = null;
  readonly #dirty = new Set<OrderedSketchSheet<TId, TReceipt, TExtra>>();
  #saveTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #maxReceipts: number;

  constructor(private readonly opts: OrderedSketchStoreOptions<TId, TReceipt, TExtra>) {
    this.#maxReceipts = opts.maxReceipts ?? DEFAULT_MAX_RECEIPTS;
  }

  ofTab(tabId: string): OrderedSketchSheet<TId, TReceipt, TExtra>[] {
    return [...this.#all().values()]
      .filter((sheet) => sheet.file.tabId === tabId)
      .sort((a, b) => a.file.number - b.file.number);
  }

  getSheet(tabId: string, sketchId: TId): OrderedSketchSheet<TId, TReceipt, TExtra> {
    const sheet = this.#all().get(sketchId);
    if (sheet === undefined || sheet.file.tabId !== tabId) {
      throw new Error("This canvas was removed.");
    }
    return sheet;
  }

  readBase(tabId: string, sketchId: TId): ImageAttachment | null {
    const { baseMimeType } = this.getSheet(tabId, sketchId).file;
    if (baseMimeType === null) return null;
    try {
      return {
        type: "image",
        mimeType: baseMimeType,
        data: fs.readFileSync(this.#path(sketchId, "base"), "utf8"),
      };
    } catch (error) {
      throw new Error(
        `Could not load canvas base image: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  create(
    tabId: string,
    instanceId: string | null,
    doc: SketchDoc,
    base: ImageAttachment | null,
    title?: string,
  ): OrderedSketchSheet<TId, TReceipt, TExtra> {
    const others = this.ofTab(tabId);
    if (others.length >= this.opts.maxPerTab) {
      throw new Error(`A session can hold at most ${this.opts.maxPerTab} canvases. Remove one first.`);
    }
    const sketchId = this.opts.createId();
    const number = (others.at(-1)?.file.number ?? 0) + 1;
    const file: OrderedSketchFile<TId> = {
      version: 1,
      sketchId,
      tabId,
      instanceId,
      number,
      ...(title !== undefined ? { title } : {}),
      revision: 0,
      baseMimeType: base?.mimeType ?? null,
      doc,
    };
    fs.mkdirSync(this.opts.dir, { recursive: true, mode: 0o700 });
    const basePath = this.#path(sketchId, "base");
    if (base !== null) {
      writeTextAtomic(basePath, base.data, 0o600);
    }
    try {
      this.#save(file);
    } catch (error) {
      if (base !== null) fs.rmSync(basePath, { force: true });
      throw error;
    }
    const sheet: OrderedSketchSheet<TId, TReceipt, TExtra> = {
      file,
      epoch: randomUUID(),
      receipts: new Map(),
      savedRevision: 0,
      failed: false,
      extra: this.opts.initExtra(file),
    };
    this.#all().set(sketchId, sheet);
    this.opts.onListChanged(tabId);
    return sheet;
  }

  rename(tabId: string, sketchId: TId, title: string): void {
    const sheet = this.getSheet(tabId, sketchId);
    const nextFile: OrderedSketchFile<TId> = { ...sheet.file, title };
    this.#save(nextFile);
    this.#dirty.delete(sheet);
    sheet.file = nextFile;
    sheet.savedRevision = nextFile.revision;
    sheet.failed = false;
    this.#publishSave(sheet);
    this.opts.onListChanged(tabId);
  }

  retrySave(tabId: string, sketchId: TId): SharedSketchSaveState {
    const sheet = this.getSheet(tabId, sketchId);
    if (!this.#dirty.has(sheet) && !sheet.failed && sheet.savedRevision === sheet.file.revision) {
      return this.saveState(sheet);
    }
    try {
      this.#save(sheet.file);
      this.#dirty.delete(sheet);
      sheet.savedRevision = sheet.file.revision;
      sheet.failed = false;
    } catch (error) {
      this.#dirty.add(sheet);
      sheet.failed = true;
      console.error(`[${this.opts.logPrefix}] could not save: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.#publishSave(sheet);
    return this.saveState(sheet);
  }

  remove(tabId: string, sketchId: TId): void {
    this.#delete(this.getSheet(tabId, sketchId));
  }

  /** Removes all sheets belonging to `tabId`, including cold files on disk. */
  removeTab(tabId: string): void {
    const matching = this.ofTab(tabId);
    for (const sheet of matching) {
      this.#delete(sheet);
    }
  }

  /**
   * Synchronous atomic commit over one sheet.
   * Checks membership and receipt before calling `prepare`. No `await` in this critical section.
   */
  commit<TResult>(
    tabId: string,
    sketchId: TId,
    authorKey: string,
    opId: string,
    prepare: (ctx: {
      sheet: OrderedSketchSheet<TId, TReceipt, TExtra>;
      seen: TReceipt | undefined;
    }) => CommitPreparation<TReceipt, TResult>,
  ): TResult {
    const sheet = this.getSheet(tabId, sketchId);
    const receiptKey = `${authorKey}\0${opId}`;
    const seen = sheet.receipts.get(receiptKey);
    const prep = prepare({ sheet, seen });
    if (prep.changed && prep.doc !== undefined) {
      sheet.file = { ...sheet.file, doc: prep.doc, revision: sheet.file.revision + 1 };
    }
    if (prep.receipt !== undefined) {
      sheet.receipts.set(receiptKey, prep.receipt);
      if (sheet.receipts.size > this.#maxReceipts) {
        sheet.receipts.delete(sheet.receipts.keys().next().value!);
      }
    }
    if (prep.changed) {
      this.#dirty.add(sheet);
      this.#saveTimer ??= setTimeout(() => this.flush(), SAVE_DELAY_MS);
    }
    prep.afterCommit?.();
    return prep.result;
  }

  /** Deletes loaded sheets whose session no longer exists without touching disk if cold. */
  sweepLoaded(sessionExists: (tabId: string, instanceId: string | null) => boolean): void {
    for (const sheet of [...(this.#sheets?.values() ?? [])]) {
      if (!sessionExists(sheet.file.tabId, sheet.file.instanceId)) {
        this.#delete(sheet);
      }
    }
  }

  clear(): void {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    this.#dirty.clear();
    try {
      fs.rmSync(this.opts.dir, { recursive: true, force: true });
      this.#sheets = null;
    } catch (error) {
      this.#sheets = null;
      throw error;
    }
  }

  inspectInventory(): { count: number; unsaved: number; tokens: string[] } {
    const jsonIds = new Map<string, string>();
    const baseIds = new Set<string>();
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(this.opts.dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw new Error("Shared canvases folder could not be read.", { cause: err });
      }
    }
    for (const entry of entries) {
      if (!entry.isFile()) {
        throw new Error("Shared canvases folder contains unrecognized files.");
      }
      if (entry.name.endsWith(".json")) {
        const id = entry.name.slice(0, -".json".length);
        if (!this.opts.isId(id)) {
          throw new Error("Shared canvases folder contains unrecognized files.");
        }
        const stat = fs.statSync(path.join(this.opts.dir, entry.name));
        jsonIds.set(id, `${id}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
      } else if (entry.name.endsWith(".base")) {
        const id = entry.name.slice(0, -".base".length);
        if (!this.opts.isId(id)) {
          throw new Error("Shared canvases folder contains unrecognized files.");
        }
        baseIds.add(id);
      } else {
        throw new Error("Shared canvases folder contains unrecognized files.");
      }
    }
    for (const baseId of baseIds) {
      if (!jsonIds.has(baseId)) {
        throw new Error("Shared canvases folder contains an orphan base image.");
      }
    }
    const allIds = new Set<string>(jsonIds.keys());
    const tokens: string[] = [...jsonIds.values()];
    let unsaved = 0;
    for (const sheet of this.#dirty) {
      unsaved += 1;
      const id = sheet.file.sketchId;
      allIds.add(id);
      tokens.push(`dirty:${id}:${sheet.file.revision}:${sheet.savedRevision}:${sheet.failed ? 1 : 0}`);
    }
    tokens.sort();
    return { count: allIds.size, unsaved, tokens };
  }

  flush(): void {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    for (const sheet of [...this.#dirty]) {
      try {
        this.#save(sheet.file);
        this.#dirty.delete(sheet);
        sheet.savedRevision = sheet.file.revision;
        sheet.failed = false;
        this.#publishSave(sheet);
      } catch (error) {
        sheet.failed = true;
        this.#publishSave(sheet);
        console.error(`[${this.opts.logPrefix}] could not save: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  saveState(sheet: OrderedSketchSheet<TId, TReceipt, TExtra>): SharedSketchSaveState {
    return {
      epoch: sheet.epoch,
      revision: sheet.file.revision,
      savedRevision: sheet.savedRevision,
      failed: sheet.failed,
    };
  }

  #publishSave(sheet: OrderedSketchSheet<TId, TReceipt, TExtra>): void {
    this.opts.onSave?.(sheet.file.tabId, sheet.file.sketchId, this.saveState(sheet));
  }

  #all(): Map<TId, OrderedSketchSheet<TId, TReceipt, TExtra>> {
    if (this.#sheets !== null) return this.#sheets;
    this.#sheets = new Map();
    const { dir } = this.opts;
    if (!fs.existsSync(dir)) return this.#sheets;
    const entries = fs.readdirSync(dir);
    const recognizedBaseIds: TId[] = [];
    for (const name of entries) {
      if (name.endsWith(".base")) {
        const id = name.slice(0, -".base".length);
        if (this.opts.isId(id)) recognizedBaseIds.push(id);
        continue;
      }
      if (!name.endsWith(".json")) continue;
      const expectedId = name.slice(0, -".json".length);
      try {
        if (!this.opts.isId(expectedId)) {
          throw new Error(`Unrecognized canvas filename '${name}'`);
        }
        const raw = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
        const file = this.opts.decodeFile(raw, name);
        if (file.sketchId !== expectedId) {
          throw new Error(`Filename id '${expectedId}' does not match decoded id '${file.sketchId}'`);
        }
        if (this.opts.shouldKeepOnLoad && !this.opts.shouldKeepOnLoad(file)) {
          fs.rmSync(this.#path(file.sketchId, "json"), { force: true });
          fs.rmSync(this.#path(file.sketchId, "base"), { force: true });
          continue;
        }
        this.#sheets.set(file.sketchId, {
          file,
          epoch: randomUUID(),
          receipts: new Map(),
          savedRevision: file.revision,
          failed: false,
          extra: this.opts.initExtra(file),
        });
      } catch (error) {
        // Preserve corrupt or unknown files for diagnosis.
        console.error(`[${this.opts.logPrefix}] skipped ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // Reconcile recognized orphan .base files whose .json was removed (only when reconciliation is enabled).
    if (this.opts.shouldKeepOnLoad) {
      for (const baseId of recognizedBaseIds) {
        if (!this.#sheets.has(baseId) && !fs.existsSync(this.#path(baseId, "json"))) {
          fs.rmSync(this.#path(baseId, "base"), { force: true });
        }
      }
    }
    return this.#sheets;
  }

  #delete(sheet: OrderedSketchSheet<TId, TReceipt, TExtra>): void {
    const { sketchId, tabId } = sheet.file;
    this.#sheets?.delete(sketchId);
    this.#dirty.delete(sheet);
    fs.rmSync(this.#path(sketchId, "json"), { force: true });
    fs.rmSync(this.#path(sketchId, "base"), { force: true });
    this.opts.onListChanged(tabId);
  }

  #save(file: OrderedSketchFile<TId>): void {
    writeTextAtomic(this.#path(file.sketchId, "json"), JSON.stringify(file), 0o600);
  }

  #path(sketchId: TId, extension: "json" | "base"): string {
    return path.join(this.opts.dir, `${sketchId}.${extension}`);
  }
}
