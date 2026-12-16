// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  LocalFileReadResult,
  MediaBytesPayload,
  ProjectFileBytesResult,
  ProjectFileReadResult,
} from "@omp-ui/core/types";
import { InlineMediaCards } from "./InlineMediaCards";
import { applyBackdropMotion } from "../../lib/backdrop-motion";
import type { FileLinkTarget, FileScope } from "../../lib/file-links";
import { useStore } from "../../store";
import { rpcTabState } from "../../test/fixtures";
import { TabPaintingContext } from "../TabPaintingContext";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TAB = "tab-inline-media-test";
const CWD = "/project";

const backendMocks = vi.hoisted(() => ({
  readProjectFile: vi.fn<
    (cwd: string, filePath: string) => Promise<ProjectFileReadResult>
  >(),
  readProjectFileBytes: vi.fn<
    (cwd: string, filePath: string) => Promise<ProjectFileBytesResult>
  >(),
  readLocalFile: vi.fn<
    (tabId: string, value: string) => Promise<LocalFileReadResult>
  >(),
}));

vi.mock("../../backend", () => ({
  backendFor: () => backendMocks,
}));

let mounted: { el: HTMLDivElement; root: Root } | null = null;
let urlSeq = 0;
const createObjectURLMock = vi.fn<(blob: Blob) => string>(() => `blob:card-${++urlSeq}`);
const revokeObjectURLMock = vi.fn();

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(
    public callback: IntersectionObserverCallback,
    public options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }
  emit(isIntersecting: boolean): void {
    this.callback(
      [{ isIntersecting } as unknown as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  }
}

function stubMatchMedia(reduced: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion") ? reduced : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: () => false,
    })),
  });
}

function mediaMetadata(overrides: Partial<MediaBytesPayload> = {}): MediaBytesPayload {
  return {
    previewKind: "image",
    mime: "image/png",
    animated: false,
    data: "cHJldmlldw==",
    size: 8,
    mtimeMs: 1000,
    ...overrides,
  };
}

function mediaBytesResult(
  path: string,
  metadata: MediaBytesPayload = mediaMetadata(),
): ProjectFileBytesResult {
  return { ok: true, path, absPath: `/project/${path}`, metadata };
}

function localTextResult(
  path: string,
  content: string,
  overrides: Partial<Extract<LocalFileReadResult, { ok: true; kind: "text" }>> = {},
): LocalFileReadResult {
  const value = path.replace(/^local:\/\//, "");
  return {
    ok: true,
    kind: "text",
    path: `local://${value}`,
    content,
    size: content.length,
    mtimeMs: 1000,
    ...overrides,
  };
}

function target(
  scope: FileScope,
  path: string,
  line?: number,
  endLine?: number,
): FileLinkTarget {
  return {
    scope,
    path,
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
  };
}

function seedStore(opts?: { instanceId?: string | null; cwd?: string }) {
  const instanceId = opts?.instanceId ?? null;
  const cwd = opts?.cwd ?? CWD;
  const project = {
    project: { path: cwd, name: "project" },
    path: cwd,
    name: "project",
    sessions: [
      {
        tabId: TAB,
        sessionId: "sess-inline",
        lineageDir: "lin-1",
        projectCwd: cwd,
        mode: "rpc-ui",
        live: "live",
        launchedAt: 1,
        cachedTitle: "Test",
        cachedModified: 1,
        settledAtMs: null,
        pinnedAtMs: null,
        snoozed: false,
        snoozedUntilMs: null,
        reminderAtMs: null,
      },
    ],
  };
  const state =
    instanceId === null
      ? { projects: [project], chats: [], remoteInstances: [] }
      : {
          projects: [],
          chats: [],
          remoteInstances: [{ id: instanceId, projects: [project], chats: [] }],
        };
  useStore.setState({
    state: state as never,
    rpc: { [TAB]: rpcTabState() },
    branchDiffRevision: {},
  });
}

function mountCards(
  targets: readonly FileLinkTarget[],
  painting?: boolean,
): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  mounted = { el, root };
  const cards = <InlineMediaCards tabId={TAB} targets={targets} />;
  act(() => {
    root.render(
      painting === undefined ? (
        cards
      ) : (
        <TabPaintingContext.Provider value={painting}>{cards}</TabPaintingContext.Provider>
      ),
    );
  });
  return el;
}

async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("InlineMediaCards", () => {
  beforeEach(() => {
    FakeIntersectionObserver.instances.length = 0;
    urlSeq = 0;
    createObjectURLMock.mockClear();
    revokeObjectURLMock.mockClear();
    backendMocks.readProjectFile.mockReset();
    backendMocks.readProjectFileBytes.mockReset();
    backendMocks.readLocalFile.mockReset();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectURLMock,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectURLMock,
    });
    stubMatchMedia(false);
    applyBackdropMotion(true);
  });

  afterEach(() => {
    if (mounted !== null) {
      const { el, root } = mounted;
      mounted = null;
      act(() => root.unmount());
      el.remove();
    }
    vi.unstubAllGlobals();
  });

  it("renders five asset cards in first-reference order with variant 2 grid, headers, facts, inert SVG/Markdown previews, and URL cleanup", async () => {
    seedStore();
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/><script>window.__inlineSvgRan=true</script></svg>';
    const markdown =
      "# Readme\n\n```html\n<!doctype html>\n<html><body><h1>plan-body</h1></body></html>\n```\n";
    backendMocks.readLocalFile.mockImplementation(async (_tabId, value) => {
      switch (value) {
        case "hero.png":
          return {
            ok: true,
            kind: "bytes",
            path: "local://hero.png",
            metadata: mediaMetadata({ size: 2048 }),
          };
        case "diagram.svg":
          return localTextResult("local://diagram.svg", svg, { size: 60 });
        case "demo.mp4":
          return {
            ok: true,
            kind: "bytes",
            path: "local://demo.mp4",
            metadata: mediaMetadata({
              previewKind: "video",
              mime: "video/mp4",
              size: 8192,
            }),
          };
        case "chime.mp3":
          return {
            ok: true,
            kind: "bytes",
            path: "local://chime.mp3",
            metadata: mediaMetadata({
              previewKind: "audio",
              mime: "audio/mpeg",
              size: 1024,
            }),
          };
        default:
          throw new Error(`unexpected local value: ${value}`);
      }
    });
    backendMocks.readProjectFile.mockResolvedValue({
      ok: true,
      path: "README.md",
      absPath: "/project/README.md",
      content: markdown,
      mtimeMs: 1000,
      size: 50,
    });
    backendMocks.readProjectFileBytes.mockRejectedValue(new Error("unexpected project bytes read"));

    const targets = [
      target("local", "local://hero.png"),
      target("local", "local://diagram.svg"),
      target("local", "local://demo.mp4"),
      target("local", "local://chime.mp3"),
      target("project", "README.md"),
    ];
    const el = mountCards(targets);
    await flush();

    expect(backendMocks.readLocalFile.mock.calls.map((call) => call[1])).toEqual([
      "hero.png",
      "diagram.svg",
      "demo.mp4",
      "chime.mp3",
    ]);
    expect(backendMocks.readProjectFile).toHaveBeenCalledWith(CWD, "README.md");
    expect(backendMocks.readProjectFileBytes).not.toHaveBeenCalled();

    const grid = el.querySelector<HTMLElement>("[data-inline-media]");
    expect(grid?.getAttribute("role")).toBe("list");
    expect(grid?.getAttribute("aria-label")).toBe("Inline media previews");
    expect(grid?.className).toContain("min-[680px]:grid-cols-2");
    expect(grid?.parentElement?.className).toContain("inline-media-container");
    const cards = Array.from(el.querySelectorAll<HTMLElement>("[data-inline-media-card]"));
    expect(cards.map((card) => card.getAttribute("data-inline-media-card"))).toEqual([
      "image",
      "svg",
      "video",
      "audio",
      "markdown",
    ]);
    expect(cards.map((card) => card.getAttribute("data-inline-media-scope"))).toEqual([
      "local",
      "local",
      "local",
      "local",
      "project",
    ]);
    expect(cards.every((card) => card.getAttribute("role") === "listitem")).toBe(true);
    expect(cards[2]!.className).toContain("col-span-full");
    expect(cards[0]!.className).not.toContain("col-span-full");
    expect(cards[1]!.className).not.toContain("col-span-full");

    expect(
      cards.map((card) => card.querySelector("button")?.getAttribute("aria-label")),
    ).toEqual([
      "Open viewer for hero.png",
      "Open viewer for diagram.svg",
      "Open viewer for demo.mp4",
      "Open viewer for chime.mp3",
      "Open viewer for README.md",
    ]);
    const factsOf = (card: HTMLElement): string =>
      card.querySelector("[data-inline-media-facts]")?.textContent ?? "";
    expect(factsOf(cards[0]!)).toBe("Image · 2.0KB");
    expect(factsOf(cards[1]!)).toBe("SVG · 60B");
    expect(factsOf(cards[2]!)).toBe("Video · 8.0KB");
    expect(factsOf(cards[3]!)).toBe("Audio · 1.0KB");
    expect(factsOf(cards[4]!)).toBe("Markdown · 50B");
    expect(cards[0]!.textContent).toContain("Image");
    expect(cards[1]!.textContent).toContain("SVG");
    expect(cards[2]!.textContent).toContain("Video");
    expect(cards[3]!.textContent).toContain("Audio");
    expect(cards[4]!.textContent).toContain("Markdown");

    const imageCard = cards[0]!;
    expect(imageCard.querySelector(".preview-checker")).not.toBeNull();
    const image = imageCard.querySelector<HTMLImageElement>(".preview-checker img")!;
    expect(image.alt).toBe("hero.png preview");
    expect(image.getAttribute("src")?.startsWith("blob:")).toBe(true);
    Object.defineProperty(image, "naturalWidth", { configurable: true, value: 640 });
    Object.defineProperty(image, "naturalHeight", { configurable: true, value: 480 });
    act(() => {
      image.dispatchEvent(new Event("load"));
    });
    await flush();
    expect(factsOf(cards[0]!)).toBe("Image · 640×480 · 2.0KB");

    const svgCard = cards[1]!;
    const svgImage = svgCard.querySelector<HTMLImageElement>(".preview-media-center img")!;
    expect(svgImage.src.startsWith("data:image/svg+xml")).toBe(true);
    expect(svgImage.alt).toBe("SVG preview");
    expect(svgCard.querySelector("script")).toBeNull();
    expect((window as unknown as Record<string, unknown>).__inlineSvgRan).toBeUndefined();

    const videoCard = cards[2]!;
    const video = videoCard.querySelector<HTMLVideoElement>("video")!;
    expect(video.controls).toBe(true);
    expect(video.autoplay).toBe(false);
    expect(video.preload).toBe("metadata");
    expect(video.src.startsWith("blob:")).toBe(true);
    Object.defineProperty(video, "duration", { configurable: true, value: 125 });
    act(() => {
      video.dispatchEvent(new Event("loadedmetadata", { bubbles: true }));
    });
    await flush();
    expect(factsOf(cards[2]!)).toBe("Video · 2:05 · 8.0KB");

    const audioCard = cards[3]!;
    const audio = audioCard.querySelector<HTMLAudioElement>("audio")!;
    expect(audio.controls).toBe(true);
    expect(audio.autoplay).toBe(false);
    expect(audio.preload).toBe("metadata");
    expect(audio.src.startsWith("blob:")).toBe(true);
    Object.defineProperty(audio, "duration", { configurable: true, value: 42 });
    act(() => {
      audio.dispatchEvent(new Event("loadedmetadata", { bubbles: true }));
    });
    await flush();
    expect(factsOf(cards[3]!)).toBe("Audio · 0:42 · 1.0KB");

    const mdCard = cards[4]!;
    expect(mdCard.querySelector(".inline-media-fade")).not.toBeNull();
    expect(mdCard.textContent).toContain("Readme");
    expect(mdCard.textContent).toContain("plan-body");
    expect(mdCard.querySelector("iframe")).toBeNull();

    expect(createObjectURLMock).toHaveBeenCalledTimes(3);
    const urls = createObjectURLMock.mock.results.map((result) => result.value as string);
    act(() => {
      mounted!.root.unmount();
      mounted!.el.remove();
    });
    mounted = null;
    expect(urls).toHaveLength(3);
    for (const url of urls) expect(revokeObjectURLMock).toHaveBeenCalledWith(url);
  });

  it("loads project media bytes and local files with canonical targets and opens Editor pane A at the same lines", async () => {
    seedStore();
    backendMocks.readLocalFile.mockResolvedValue({
      ok: true,
      kind: "bytes",
      path: "local://assets/pic.png",
      metadata: mediaMetadata({ size: 512 }),
    });
    backendMocks.readProjectFileBytes.mockResolvedValue(
      mediaBytesResult(
        "assets/clip.mp4",
        mediaMetadata({ previewKind: "video", mime: "video/mp4", size: 2048 }),
      ),
    );
    const targets = [
      target("local", "local://assets/pic.png", 4, 6),
      target("project", "assets/clip.mp4", 10),
    ];
    const el = mountCards(targets);
    await flush();

    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "assets/pic.png");
    expect(backendMocks.readProjectFileBytes).toHaveBeenCalledWith(CWD, "assets/clip.mp4");
    expect(backendMocks.readProjectFile).not.toHaveBeenCalled();

    const localOpen = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Open viewer for pic.png"]',
    )!;
    act(() => localOpen.click());
    expect(useStore.getState().rpc[TAB]?.editorPane.open).toBe(true);
    expect(useStore.getState().rpc[TAB]?.editorPane.activePath).toBe("local://assets/pic.png");
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles[0]).toMatchObject({
      path: "local://assets/pic.png",
      selection: { line: 4, endLine: 6 },
    });

    const projectOpen = el.querySelector<HTMLButtonElement>(
      'button[aria-label="Open viewer for clip.mp4"]',
    )!;
    act(() => projectOpen.click());
    expect(useStore.getState().rpc[TAB]?.editorPane.activePath).toBe("assets/clip.mp4");
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles).toHaveLength(2);
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles[1]).toMatchObject({
      path: "assets/clip.mp4",
      selection: { line: 10 },
    });
  });

  it("renders visible error cards and hides not-found, legacy, and outside targets", async () => {
    seedStore();
    const targets = [
      target("local", "local://missing.png"),
      target("local", "local://legacy.svg"),
      target("local", "local://outside.png"),
      target("local", "local://big.mp4"),
      target("project", "assets/big.png"),
      target("project", "assets/bad.png"),
      target("project", "assets/locked.png"),
      target("project", "assets/err.png"),
      target("project", "assets/missing.png"),
    ];
    backendMocks.readLocalFile.mockImplementation(async (_tabId, value) => {
      switch (value) {
        case "missing.png":
          return { ok: false, reason: "not-found" };
        case "legacy.svg":
          return { ok: false, reason: "legacy" };
        case "outside.png":
          return { ok: false, reason: "outside" };
        case "big.mp4":
          return {
            ok: false,
            reason: "too-large",
            size: 40 * 1024 * 1024,
            maxBytes: 32 * 1024 * 1024,
            previewKind: "video",
          };
        default:
          throw new Error(`unexpected local value: ${value}`);
      }
    });
    backendMocks.readProjectFileBytes.mockImplementation(async (_cwd, path) => {
      switch (path) {
        case "assets/big.png":
          return {
            ok: false,
            reason: "too-large",
            size: 30 * 1024 * 1024,
            maxBytes: 24 * 1024 * 1024,
            previewKind: "image",
          };
        case "assets/bad.png":
          return { ok: false, reason: "unsupported" };
        case "assets/locked.png":
          return { ok: false, reason: "forbidden" };
        case "assets/err.png":
          return { ok: false, reason: "read-error", message: "EIO" };
        case "assets/missing.png":
          return { ok: false, reason: "not-found" };
        default:
          throw new Error(`unexpected project path: ${path}`);
      }
    });

    const el = mountCards(targets);
    await flush();

    expect(createObjectURLMock).not.toHaveBeenCalled();
    const cards = Array.from(el.querySelectorAll<HTMLElement>("article[data-inline-media-card]"));
    expect(cards).toHaveLength(5);
    const cardFor = (name: string): HTMLElement | undefined =>
      cards.find((card) => card.textContent?.includes(name));
    expect(cardFor("big.mp4")?.textContent).toContain("Too large to preview");
    expect(cardFor("big.mp4")?.textContent).toContain(
      "40.0MB exceeds the 32.0MB Video preview limit.",
    );
    expect(cardFor("big.png")?.textContent).toContain("Too large to preview");
    expect(cardFor("big.png")?.textContent).toContain(
      "30.0MB exceeds the 24.0MB Image preview limit.",
    );
    expect(cardFor("bad.png")?.textContent).toContain("This file cannot be previewed.");
    expect(cardFor("locked.png")?.textContent).toContain("This file cannot be previewed.");
    expect(cardFor("err.png")?.textContent).toContain("Preview unavailable.");
    expect(cardFor("missing.png")).toBeUndefined();
    expect(cardFor("legacy.svg")).toBeUndefined();
    expect(cardFor("outside.png")).toBeUndefined();
    expect(el.textContent).not.toContain("legacy.svg");
    expect(el.textContent).not.toContain("outside.png");
    expect(
      Array.from(el.querySelectorAll("button")).filter((b) =>
        b.getAttribute("aria-label")?.startsWith("Open viewer for "),
      ),
    ).toHaveLength(5);
    expect(
      Array.from(el.querySelectorAll("button")).some((b) => b.textContent?.trim() === "Retry"),
    ).toBe(false);

    act(() => el.querySelector<HTMLButtonElement>(
      'button[aria-label="Open viewer for bad.png"]',
    )!.click());
    expect(useStore.getState().rpc[TAB]?.editorPane.activePath).toBe("assets/bad.png");
    expect(useStore.getState().rpc[TAB]?.editorPane.openFiles).toHaveLength(1);
  });

  it("loads immediately when IntersectionObserver is unavailable and lazily only after intersection when it exists", async () => {
    seedStore();
    backendMocks.readLocalFile.mockImplementation(async (_tabId, value) => ({
      ok: true,
      kind: "bytes",
      path: `local://${value}`,
      metadata: mediaMetadata(),
    }));

    const immediate = mountCards([target("local", "local://immediate.png")]);
    await flush();
    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "immediate.png");
    expect(immediate.querySelector('[data-inline-media-card="image"] img')).not.toBeNull();
    act(() => {
      mounted!.root.unmount();
      mounted!.el.remove();
    });
    mounted = null;
    backendMocks.readLocalFile.mockClear();

    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    backendMocks.readLocalFile.mockImplementation(async (_tabId, value) => ({
      ok: true,
      kind: "bytes",
      path: `local://${value}`,
      metadata: mediaMetadata(),
    }));
    const el = mountCards([
      target("local", "local://hero.png"),
      target("local", "local://second.png"),
    ]);
    await flush();

    expect(FakeIntersectionObserver.instances).toHaveLength(4);
    expect(backendMocks.readLocalFile).not.toHaveBeenCalled();
    expect(el.querySelectorAll("[data-inline-media-card]")).toHaveLength(2);
    expect(el.querySelectorAll(".animate-pulse")).toHaveLength(2);
    const heroLoad = FakeIntersectionObserver.instances[0]!;
    const heroVisibility = FakeIntersectionObserver.instances[1]!;
    const secondLoad = FakeIntersectionObserver.instances[2]!;
    expect(heroLoad.options?.rootMargin).toBe("120px");
    expect(heroLoad.observe).toHaveBeenCalledTimes(1);
    expect(heroVisibility.observe).toHaveBeenCalledTimes(1);

    act(() => heroLoad.emit(true));
    await flush();
    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "hero.png");
    expect(backendMocks.readLocalFile).toHaveBeenCalledTimes(1);
    expect(heroLoad.disconnect).toHaveBeenCalled();
    expect(heroVisibility.disconnect).not.toHaveBeenCalled();

    act(() => secondLoad.emit(true));
    await flush();
    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "second.png");
    expect(backendMocks.readLocalFile).toHaveBeenCalledTimes(2);
  });

  it("pauses native media while scrolled offscreen and when the tab stops painting", async () => {
    seedStore();
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    backendMocks.readLocalFile.mockResolvedValue({
      ok: true,
      kind: "bytes",
      path: "local://demo.mp4",
      metadata: mediaMetadata({ previewKind: "video", mime: "video/mp4", size: 8192 }),
    });
    const targets = [target("local", "local://demo.mp4")];
    const el = mountCards(targets, true);
    await flush();
    expect(FakeIntersectionObserver.instances).toHaveLength(2);
    const loadObserver = FakeIntersectionObserver.instances[0]!;
    const visibilityObserver = FakeIntersectionObserver.instances[1]!;
    expect(backendMocks.readLocalFile).not.toHaveBeenCalled();

    act(() => loadObserver.emit(true));
    await flush();
    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "demo.mp4");
    const video = el.querySelector<HTMLVideoElement>('[data-inline-media-card="video"] video')!;
    expect(video).not.toBeNull();
    expect(video.controls).toBe(true);
    expect(video.autoplay).toBe(false);

    let paused = false;
    const pause = vi.fn(() => {
      paused = true;
    });
    Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
    Object.defineProperty(video, "pause", { configurable: true, value: pause });

    act(() => visibilityObserver.emit(false));
    await flush();
    expect(pause).toHaveBeenCalledTimes(1);

    paused = false;
    pause.mockClear();
    act(() => visibilityObserver.emit(true));
    await flush();
    expect(pause).not.toHaveBeenCalled();

    paused = false;
    pause.mockClear();
    act(() => {
      mounted!.root.render(
        <TabPaintingContext.Provider value={false}>
          <InlineMediaCards tabId={TAB} targets={targets} />
        </TabPaintingContext.Provider>,
      );
    });
    await flush();
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("uses a decoded still frame for animated images while motion is off, leaves static images unchanged, and revokes all URLs", async () => {
    seedStore();
    applyBackdropMotion(false);
    const frame = {
      displayWidth: 2,
      displayHeight: 2,
      codedWidth: 2,
      codedHeight: 2,
      close: vi.fn(),
    };
    const decoderClose = vi.fn();
    const decode = vi.fn().mockResolvedValue({ image: frame });
    class FakeImageDecoder {
      static isTypeSupported = vi.fn().mockResolvedValue(true);
      decode = decode;
      close = decoderClose;
    }
    const drawImage = vi.fn();
    class FakeOffscreenCanvas {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext = vi.fn(() => ({ drawImage }));
      convertToBlob = vi.fn().mockResolvedValue(new Blob(["still"], { type: "image/png" }));
    }
    vi.stubGlobal("ImageDecoder", FakeImageDecoder);
    vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
    backendMocks.readLocalFile.mockImplementation(async (_tabId, value) => {
      if (value === "anim.gif") {
        return {
          ok: true,
          kind: "bytes",
          path: "local://anim.gif",
          metadata: mediaMetadata({ mime: "image/gif", animated: true, data: "Z2lm" }),
        };
      }
      return {
        ok: true,
        kind: "bytes",
        path: "local://static.png",
        metadata: mediaMetadata({ mime: "image/png", animated: false, data: "YWJj" }),
      };
    });

    const el = mountCards([
      target("local", "local://anim.gif"),
      target("local", "local://static.png"),
    ]);
    await flush(8);

    const cards = Array.from(el.querySelectorAll<HTMLElement>("article"));
    const cardFor = (name: string): HTMLElement =>
      cards.find((card) => card.textContent?.includes(name))!;
    const animCard = cardFor("anim.gif");
    const staticCard = cardFor("static.png");
    expect(animCard.querySelector(".preview-checker")).not.toBeNull();
    expect(animCard.querySelector('[role="alert"]')).toBeNull();

    const calls = createObjectURLMock.mock.calls;
    const urls = createObjectURLMock.mock.results.map((result) => result.value as string);
    expect(urls).toHaveLength(3);
    const gifUrl = urls.find((url) => {
      const blob = calls[urls.indexOf(url)]![0];
      return blob.type === "image/gif";
    })!;
    const stillUrl = urls.find((url) => {
      const blob = calls[urls.indexOf(url)]![0];
      return blob.type === "image/png" && blob.size === 5;
    })!;
    const staticUrl = urls.find((url) => {
      const blob = calls[urls.indexOf(url)]![0];
      return blob.type === "image/png" && blob.size === 3;
    })!;
    expect(gifUrl).toBeDefined();
    expect(stillUrl).toBeDefined();
    expect(staticUrl).toBeDefined();
    expect(gifUrl).not.toBe(stillUrl);
    expect(stillUrl).not.toBe(staticUrl);

    const animImage = animCard.querySelector<HTMLImageElement>(".preview-checker img")!;
    expect(animImage.getAttribute("src")).toBe(stillUrl);
    expect(animImage.getAttribute("src")).not.toBe(gifUrl);
    expect(Array.from(animCard.querySelectorAll("img")).every((img) => img.src !== gifUrl)).toBe(
      true,
    );
    const staticImage = staticCard.querySelector<HTMLImageElement>(".preview-checker img")!;
    expect(staticImage.getAttribute("src")).toBe(staticUrl);
    expect(drawImage).toHaveBeenCalledWith(frame, 0, 0, 2, 2);
    expect(frame.close).toHaveBeenCalled();
    expect(decoderClose).toHaveBeenCalled();

    act(() => {
      mounted!.root.unmount();
      mounted!.el.remove();
    });
    mounted = null;
    for (const url of [gifUrl, stillUrl, staticUrl]) {
      expect(revokeObjectURLMock).toHaveBeenCalledWith(url);
    }
  });

  it("revokes stale media bytes that resolve after unmount", async () => {
    seedStore();
    const deferred = Promise.withResolvers<LocalFileReadResult>();
    backendMocks.readLocalFile.mockReturnValueOnce(deferred.promise);
    mountCards([target("local", "local://slow.png")]);
    await flush();
    expect(backendMocks.readLocalFile).toHaveBeenCalledWith(TAB, "slow.png");
    expect(createObjectURLMock).not.toHaveBeenCalled();

    act(() => {
      mounted!.root.unmount();
      mounted!.el.remove();
    });
    mounted = null;
    await act(async () => {
      deferred.resolve({
        ok: true,
        kind: "bytes",
        path: "local://slow.png",
        metadata: mediaMetadata(),
      });
      await Promise.resolve();
    });
    await flush();
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLMock).toHaveBeenCalledWith(
      createObjectURLMock.mock.results[0]!.value as string,
    );
  });
});
