import { describe, expect, it, vi } from "vitest";
import { parseMediaCatalog, readMediaCatalog } from "./media-catalog";
import { MEDIA_MIN_OMP, evalMediaPaths, supportsMedia } from "./eval-media";

describe("media-catalog", () => {
  it("accepts only stencil/fal/* rows with supported kinds, deduping in order", () => {
    const parsed = parseMediaCatalog({
      models: [
        { provider: "stencil", id: "fal/flux/dev", selector: "stencil/fal/flux/dev", name: "Flux Dev", kind: "image" },
        { provider: "stencil", id: "fal/flux/dev", selector: "stencil/fal/flux/dev", name: "Dup", kind: "image" },
        { provider: "stencil", id: "fal/kling/v2", selector: "stencil/fal/kling/v2", name: "", kind: "video" },
        { provider: "stencil", id: "fal/tripo", selector: "stencil/fal/tripo", name: "Tripo", kind: "3d" },
        { provider: "other", id: "fal/bad", selector: "other/fal/bad", name: "Bad", kind: "image" },
        { provider: "stencil", id: "openai/gpt-image", selector: "stencil/openai/gpt-image", name: "NoFal", kind: "image" },
        { provider: "stencil", id: "fal/mismatch", selector: "stencil/fal/other", name: "Mismatch", kind: "image" },
        { provider: "stencil", id: "fal/chat", selector: "stencil/fal/chat", name: "Chat", kind: "chat" },
      ],
    });
    expect(parsed).toEqual([
      { selector: "stencil/fal/flux/dev", name: "Flux Dev", kind: "image" },
      { selector: "stencil/fal/kling/v2", name: "fal/kling/v2", kind: "video" },
      { selector: "stencil/fal/tripo", name: "Tripo", kind: "3d" },
    ]);
    expect(parseMediaCatalog({ models: "invalid" })).toBeNull();
  });

  it("invokes omp models stencil --kind all --json and distinguishes empty vs failure", async () => {
    const run = vi.fn(async () => JSON.stringify({ models: [] }));
    const empty = await readMediaCatalog({ ompPath: "/bin/omp", env: {} }, run);
    expect(run).toHaveBeenCalledWith(
      ["models", "stencil", "--kind", "all", "--json"],
      expect.objectContaining({ env: {} }),
    );
    expect(empty).toEqual({ models: [], discovered: true, error: null });

    const missing = await readMediaCatalog({ ompPath: null });
    expect(missing.discovered).toBe(false);

    const malformed = await readMediaCatalog({ ompPath: "/bin/omp" }, async () => "not-json");
    expect(malformed.discovered).toBe(false);

    const threw = await readMediaCatalog(
      { ompPath: "/bin/omp" },
      async () => {
        throw new Error("secret token leaked");
      },
    );
    expect(threw.discovered).toBe(false);
    expect(threw.error).not.toContain("secret");
  });
});

describe("eval-media", () => {
  it("gates support at 19.9.0", () => {
    expect(MEDIA_MIN_OMP).toBe("19.9.0");
    expect(supportsMedia(null)).toBe(false);
    expect(supportsMedia("19.8.16")).toBe(false);
    expect(supportsMedia("19.9.0")).toBe(true);
    expect(supportsMedia("19.10.0")).toBe(true);
  });

  it("validates and deduplicates eval details.mediaPaths", () => {
    expect(evalMediaPaths("bash", { mediaPaths: ["out.png"] })).toBeUndefined();
    expect(
      evalMediaPaths("eval", {
        mediaPaths: [
          "out.png",
          "out.png",
          "https://example.com/a.png",
          "file:///etc/passwd",
          "\\\\server\\share\\a.png",
          "/dev/null",
          "bad\0path.png",
          "C:\\renders\\hero.png",
          "/tmp/omp-media/call-1/voice.mp3",
          "",
        ],
      }),
    ).toEqual(["out.png", "C:\\renders\\hero.png", "/tmp/omp-media/call-1/voice.mp3"]);
  });
});
