/**
 * Offscreen painter for solo ("You + agent") canvas `view` snapshots.
 * Follows `plan-verifier.ts`: lazy, serialized, disposable hidden BrowserWindow
 * with a dedicated ephemeral partition, no preload/Node, sandboxed, bounded to
 * 4 queued jobs and a 15-second total deadline per job.
 */
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { BrowserWindow, session, type Session } from "electron";
import type { SketchDoc } from "@omp-ui/core/sketch";
import { intersectRegionWithDoc, type SoloSketchRegion } from "@omp-ui/core/solo-sketch";
import type { ImageAttachment } from "@omp-ui/core/types";

export const SOLO_PAINTER_DEADLINE_MS = 15_000;
export const SOLO_PAINTER_MAX_QUEUE = 4;

export interface SoloCanvasRenderResult {
  readonly image: ImageAttachment;
  readonly contentRect: SoloSketchRegion;
  readonly scale: number;
  readonly origin: { readonly x: number; readonly y: number };
}

export interface SoloPainterArgs {
  readonly doc: SketchDoc;
  readonly base: ImageAttachment | null;
  readonly region: SoloSketchRegion;
}

export interface PainterPage {
  ready(): Promise<void>;
  invoke(args: SoloPainterArgs): Promise<SoloCanvasRenderResult>;
  dispose(): void;
}

export interface SoloCanvasPainterDeps {
  createPage?: () => Promise<PainterPage>;
  deadlineMs?: number;
}

interface PainterJob {
  readonly args: SoloPainterArgs;
  readonly enqueuedAt: number;
  readonly signal: AbortSignal;
  readonly resolve: (result: SoloCanvasRenderResult) => void;
  readonly reject: (error: Error) => void;
  cancelled: boolean;
}

export class SoloCanvasPainter {
  #page: PainterPage | null = null;
  #pagePromise: Promise<PainterPage> | null = null;
  #pageGen = 0;
  #active: PainterJob | null = null;
  readonly #pending: PainterJob[] = [];
  #draining = false;
  #disposed = false;
  readonly #createPage: () => Promise<PainterPage>;
  readonly #deadlineMs: number;

  constructor(deps: SoloCanvasPainterDeps = {}) {
    this.#createPage = deps.createPage ?? (() => BrowserPainterPage.create());
    this.#deadlineMs = deps.deadlineMs ?? SOLO_PAINTER_DEADLINE_MS;
  }

  render(
    doc: SketchDoc,
    base: ImageAttachment | null,
    region: SoloSketchRegion | null,
    signal: AbortSignal,
  ): Promise<SoloCanvasRenderResult> {
    if (this.#disposed) {
      return Promise.reject(new Error("Canvas painter is disposed."));
    }
    if (signal.aborted) {
      return Promise.reject(new Error("Canvas render cancelled."));
    }
    const targetRegion: SoloSketchRegion = region
      ? (() => {
          const clipped = intersectRegionWithDoc(doc, region);
          if (!clipped) throw new Error("Requested region does not intersect the canvas.");
          return clipped;
        })()
      : { x: 0, y: 0, w: doc.width, h: doc.height };

    if (this.#pending.length + (this.#active ? 1 : 0) >= SOLO_PAINTER_MAX_QUEUE) {
      return Promise.reject(new Error("Canvas painter queue is full; try again shortly."));
    }

    return new Promise<SoloCanvasRenderResult>((resolve, reject) => {
      const job: PainterJob = {
        args: { doc, base, region: targetRegion },
        enqueuedAt: Date.now(),
        signal,
        resolve,
        reject,
        cancelled: false,
      };
      const onAbort = () => {
        job.cancelled = true;
        const idx = this.#pending.indexOf(job);
        if (idx >= 0) {
          this.#pending.splice(idx, 1);
          job.reject(new Error("Canvas render cancelled."));
        } else if (this.#active === job) {
          this.#destroyPage();
          job.reject(new Error("Canvas render cancelled."));
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#pending.push(job);
      void this.#drain();
    });
  }

  dispose(): void {
    this.#disposed = true;
    this.#destroyPage();
    while (this.#pending.length > 0) {
      const job = this.#pending.shift()!;
      job.cancelled = true;
      job.reject(new Error("Canvas painter is disposed."));
    }
    if (this.#active) {
      const active = this.#active;
      this.#active = null;
      active.cancelled = true;
      active.reject(new Error("Canvas painter is disposed."));
    }
  }

  #destroyPage(): void {
    this.#pageGen += 1;
    const page = this.#page;
    this.#page = null;
    this.#pagePromise = null;
    if (page) {
      try {
        page.dispose();
      } catch {
        // Ignore teardown errors on already-dead pages.
      }
    }
  }

  async #ensurePage(): Promise<PainterPage> {
    if (this.#page) return this.#page;
    if (!this.#pagePromise) {
      const gen = this.#pageGen;
      const promise = this.#createPage().then(async (page) => {
        if (this.#disposed || gen !== this.#pageGen) {
          page.dispose();
          throw new Error("Canvas painter page was superseded.");
        }
        try {
          await page.ready();
        } catch (err) {
          page.dispose();
          throw err;
        }
        if (this.#disposed || gen !== this.#pageGen) {
          page.dispose();
          throw new Error("Canvas painter page was superseded.");
        }
        this.#page = page;
        return page;
      });
      this.#pagePromise = promise;
    }
    const pending = this.#pagePromise;
    try {
      return await pending;
    } catch (error) {
      if (this.#pagePromise === pending) this.#pagePromise = null;
      throw error;
    }
  }

  async #drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      while (!this.#disposed && this.#pending.length > 0) {
        const job = this.#pending.shift()!;
        if (job.cancelled || job.signal.aborted) continue;
        this.#active = job;
        const remainingMs = this.#deadlineMs - (Date.now() - job.enqueuedAt);
        if (remainingMs <= 0) {
          this.#active = null;
          job.reject(new Error("Canvas render timed out."));
          continue;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const result = await new Promise<SoloCanvasRenderResult>((resolve, reject) => {
            timer = setTimeout(() => {
              this.#destroyPage();
              reject(new Error("Canvas render timed out."));
            }, remainingMs);
            this.#ensurePage()
              .then((page) => page.invoke(job.args))
              .then(resolve, (err) => {
                this.#destroyPage();
                reject(err instanceof Error ? err : new Error(String(err)));
              });
          });
          if (!job.cancelled && !job.signal.aborted) {
            job.resolve(result);
          }
        } catch (error) {
          if (!job.cancelled) {
            job.reject(error instanceof Error ? error : new Error(String(error)));
          }
        } finally {
          clearTimeout(timer);
          if (this.#active === job) this.#active = null;
        }
      }
    } finally {
      this.#draining = false;
    }
  }
}

class BrowserPainterPage implements PainterPage {
  private constructor(
    private readonly win: BrowserWindow,
    private readonly ses: Session,
  ) {}

  static async create(): Promise<PainterPage> {
    const partition = `solo-canvas-painter-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const ses = session.fromPartition(partition, { cache: false });
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (event) => event.preventDefault());

    const win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: {
        session: ses,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

    const devUrl = process.env["ELECTRON_RENDERER_URL"];
    const targetUrl = devUrl
      ? new URL("solo-canvas-painter.html", devUrl.endsWith("/") ? devUrl : `${devUrl}/`).toString()
      : pathToFileURL(path.join(__dirname, "../renderer/solo-canvas-painter.html")).toString();

    win.webContents.on("will-navigate", (event, url) => {
      if (url !== targetUrl) event.preventDefault();
    });

    await win.loadURL(targetUrl);
    return new BrowserPainterPage(win, ses);
  }

  async ready(): Promise<void> {
    const ok = await this.win.webContents.executeJavaScript("typeof window.ompSoloCanvasPainter?.render === 'function'");
    if (!ok) throw new Error("Solo canvas painter page failed to initialize.");
  }

  async invoke(args: SoloPainterArgs): Promise<SoloCanvasRenderResult> {
    if (this.win.isDestroyed()) throw new Error("Canvas painter window was destroyed.");
    const payload = JSON.stringify(args);
    const raw = await this.win.webContents.executeJavaScript(
      `window.ompSoloCanvasPainter.render(${payload})`,
    );
    if (!raw || typeof raw !== "object") {
      throw new Error("Canvas painter returned an invalid result.");
    }
    return raw as SoloCanvasRenderResult;
  }

  dispose(): void {
    if (!this.win.isDestroyed()) this.win.destroy();
    void this.ses.clearStorageData().catch(() => {});
  }
}
