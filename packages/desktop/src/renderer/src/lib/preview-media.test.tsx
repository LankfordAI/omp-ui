// @vitest-environment jsdom
import { act, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyBackdropMotion } from "./backdrop-motion";
import {
  createBlobPreview,
  decodeStillFrame,
  revokeBlobUrl,
  useMotionAllowed,
  usePauseWhenHidden,
} from "./preview-media";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: { el: HTMLDivElement; root: Root } | null = null;
let urlSeq = 0;
const createObjectURLMock = vi.fn<(blob: Blob) => string>(() => `blob:mock-${++urlSeq}`);
const revokeObjectURLMock = vi.fn();

function mount(node: ReactNode): HTMLDivElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  mounted = { el, root };
  act(() => {
    root.render(node);
  });
  return el;
}

function unmount(): void {
  if (mounted === null) return;
  const { el, root } = mounted;
  mounted = null;
  act(() => root.unmount());
  el.remove();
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

function MotionProbe() {
  const allowed = useMotionAllowed();
  return <span data-motion-allowed={allowed ? "true" : "false"} />;
}

function PauseHarness({ active }: { active: boolean }) {
  const ref = useRef<HTMLMediaElement | null>(null);
  usePauseWhenHidden(ref, active);
  return (
    <video
      ref={(element) => {
        ref.current = element;
      }}
    />
  );
}

function installMediaPlaybackState(video: HTMLVideoElement) {
  let paused = false;
  const pause = vi.fn(() => {
    paused = true;
  });
  Object.defineProperty(video, "paused", {
    configurable: true,
    get: () => paused,
  });
  Object.defineProperty(video, "pause", {
    configurable: true,
    value: pause,
  });
  return {
    setPaused: (value: boolean) => {
      paused = value;
    },
    pause,
  };
}

describe("preview-media helpers", () => {
  beforeEach(() => {
    urlSeq = 0;
    createObjectURLMock.mockClear();
    revokeObjectURLMock.mockClear();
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
    unmount();
    Reflect.deleteProperty(document, "hidden");
    vi.unstubAllGlobals();
  });

  it("decodes base64 into a typed Blob and creates and revokes one owned URL", () => {
    const { blob, url } = createBlobPreview("aGVsbG8=", "text/plain");
    expect(blob.type).toBe("text/plain");
    expect(blob.size).toBe(5);
    expect(url).toBe("blob:mock-1");
    expect(createObjectURLMock).toHaveBeenCalledWith(blob);

    revokeBlobUrl(url);
    expect(revokeObjectURLMock).toHaveBeenCalledWith(url);

    revokeBlobUrl(undefined);
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1);

    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(() => {
        throw new Error("already revoked");
      }),
    });
    expect(() => revokeBlobUrl("blob:bad")).not.toThrow();
  });

  it("returns null for still-frame decoding when WebCodecs is unavailable", async () => {
    vi.stubGlobal("ImageDecoder", undefined);
    vi.stubGlobal("OffscreenCanvas", undefined);
    expect(await decodeStillFrame(new Blob(["x"]), "image/gif")).toBeNull();
  });

  it("returns null when the browser cannot decode the image type", async () => {
    const isTypeSupported = vi.fn().mockResolvedValue(false);
    class FakeImageDecoder {
      static isTypeSupported = isTypeSupported;
      decode = vi.fn();
      close = vi.fn();
    }
    vi.stubGlobal("ImageDecoder", FakeImageDecoder);
    vi.stubGlobal("OffscreenCanvas", class {});
    expect(await decodeStillFrame(new Blob(["x"]), "image/gif")).toBeNull();
    expect(isTypeSupported).toHaveBeenCalledWith("image/gif");
  });

  it("decodes the first frame into an owned PNG URL and closes decoder resources", async () => {
    const frame = {
      displayWidth: 4,
      displayHeight: 3,
      codedWidth: 4,
      codedHeight: 3,
      close: vi.fn(),
    };
    const decoderClose = vi.fn();
    const decode = vi.fn().mockResolvedValue({ image: frame });
    class FakeImageDecoder {
      static isTypeSupported = vi.fn().mockResolvedValue(true);
      constructor(init: { data: Uint8Array; type: string }) {
        expect(init.data).toBeInstanceOf(Uint8Array);
        expect(init.type).toBe("image/gif");
      }
      decode = decode;
      close = decoderClose;
    }
    const drawImage = vi.fn();
    let canvasSize: { width: number; height: number } | null = null;
    const convertToBlob = vi.fn().mockResolvedValue(new Blob(["still"], { type: "image/png" }));
    class FakeOffscreenCanvas {
      constructor(
        public width: number,
        public height: number,
      ) {
        canvasSize = { width, height };
      }
      getContext = vi.fn(() => ({ drawImage }));
      convertToBlob = convertToBlob;
    }
    vi.stubGlobal("ImageDecoder", FakeImageDecoder);
    vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);

    const result = await decodeStillFrame(new Blob(["abc"]), "image/gif");
    expect(result).toBe("blob:mock-1");
    expect(canvasSize).toEqual({ width: 4, height: 3 });
    expect(drawImage).toHaveBeenCalledWith(frame, 0, 0, 4, 3);
    expect(convertToBlob).toHaveBeenCalledWith({ type: "image/png" });
    expect(frame.close).toHaveBeenCalled();
    expect(decoderClose).toHaveBeenCalled();
  });

  it("returns null and closes a partially opened decoder when frame capture fails", async () => {
    const decoderClose = vi.fn();
    class FakeImageDecoder {
      static isTypeSupported = vi.fn().mockResolvedValue(true);
      decode = vi.fn().mockRejectedValue(new Error("bad frame"));
      close = decoderClose;
    }
    class FakeOffscreenCanvas {
      getContext = vi.fn(() => ({ drawImage: vi.fn() }));
      convertToBlob = vi.fn();
    }
    vi.stubGlobal("ImageDecoder", FakeImageDecoder);
    vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
    expect(await decodeStillFrame(new Blob(["x"]), "image/gif")).toBeNull();
    expect(decoderClose).toHaveBeenCalled();
  });

  it("allows motion only when backdrop motion is on, the OS is not reduced-motion, and the page is visible", () => {
    const el = mount(<MotionProbe />);
    expect(el.querySelector("[data-motion-allowed]")?.getAttribute("data-motion-allowed")).toBe(
      "true",
    );
    act(() => {
      applyBackdropMotion(false);
    });
    expect(el.querySelector("[data-motion-allowed]")?.getAttribute("data-motion-allowed")).toBe(
      "false",
    );
    act(() => {
      applyBackdropMotion(true);
    });
    expect(el.querySelector("[data-motion-allowed]")?.getAttribute("data-motion-allowed")).toBe(
      "true",
    );
    unmount();

    stubMatchMedia(true);
    const reducedEl = mount(<MotionProbe />);
    expect(
      reducedEl.querySelector("[data-motion-allowed]")?.getAttribute("data-motion-allowed"),
    ).toBe("false");
    unmount();

    stubMatchMedia(false);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    const hiddenEl = mount(<MotionProbe />);
    expect(
      hiddenEl.querySelector("[data-motion-allowed]")?.getAttribute("data-motion-allowed"),
    ).toBe("false");
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(
      hiddenEl.querySelector("[data-motion-allowed]")?.getAttribute("data-motion-allowed"),
    ).toBe("true");
  });

  it("pauses media for inactive tabs, hidden pages, and blocked play attempts without playing", () => {
    const el = mount(<PauseHarness active={true} />);
    const video = el.querySelector<HTMLVideoElement>("video")!;
    const playback = installMediaPlaybackState(video);

    act(() => {
      mounted!.root.render(<PauseHarness active={false} />);
    });
    expect(playback.pause).toHaveBeenCalledTimes(1);
    expect(video.paused).toBe(true);

    playback.setPaused(false);
    playback.pause.mockClear();
    act(() => {
      mounted!.root.render(<PauseHarness active={true} />);
    });
    expect(playback.pause).not.toHaveBeenCalled();

    playback.setPaused(false);
    playback.pause.mockClear();
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(playback.pause).toHaveBeenCalledTimes(1);

    playback.setPaused(false);
    playback.pause.mockClear();
    act(() => {
      video.dispatchEvent(new Event("play"));
    });
    expect(playback.pause).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    playback.setPaused(false);
    playback.pause.mockClear();
    act(() => {
      video.dispatchEvent(new Event("play"));
    });
    expect(playback.pause).not.toHaveBeenCalled();
  });
});
