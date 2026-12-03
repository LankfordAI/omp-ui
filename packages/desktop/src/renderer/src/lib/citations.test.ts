import { describe, expect, it } from "vitest";
import {
  buildSessionCitationIndex,
  EMPTY_SESSION_CITATION_INDEX,
  resolveCitation,
} from "./citations";
import type { RenderItem, UserItem } from "./transcript";

function userItem(id: string, overrides: Partial<UserItem> = {}): UserItem {
  return {
    kind: "user",
    id,
    text: "prompt",
    ...overrides,
  };
}

describe("session citation index (issue #1554)", () => {
  it("returns EMPTY_SESSION_CITATION_INDEX fast path when no user item has attachments or citations", () => {
    const items: RenderItem[] = [
      userItem("u1"),
      { kind: "assistant", id: "a1", text: "hi", thinking: "", narration: "", streaming: false },
    ];
    expect(buildSessionCitationIndex(items)).toBe(EMPTY_SESSION_CITATION_INDEX);
    expect(resolveCitation(null, "IMG", 1)).toBeNull();
  });

  it("numbers images monotonically across multiple user turns and orders viewerImages numerically", () => {
    const items: RenderItem[] = [
      userItem("u1", {
        images: [
          { data: "img1data", mimeType: "image/png" },
          { data: "img2data", mimeType: "image/webp" },
        ],
      }),
      { kind: "assistant", id: "a1", text: "ok", thinking: "", narration: "", streaming: false },
      userItem("u2", {
        images: [{ data: "img3data", mimeType: "image/jpeg" }],
      }),
    ];
    const index = buildSessionCitationIndex(items);
    const c1 = resolveCitation(index, "IMG", 1);
    const c2 = resolveCitation(index, "IMG", 2);
    const c3 = resolveCitation(index, "IMG", 3);
    expect(c1?.label).toBe("Image #1");
    expect(c1?.image?.src).toBe("data:image/png;base64,img1data");
    expect(c2?.label).toBe("Image #2");
    expect(c2?.image?.src).toBe("data:image/webp;base64,img2data");
    expect(c3?.label).toBe("Image #3");
    expect(c3?.image?.src).toBe("data:image/jpeg;base64,img3data");
    expect(index.viewerImages.map((v) => v.label)).toEqual(["Image #1", "Image #2", "Image #3"]);
    expect(index.viewerIndexByKey.get("IMG:1")).toBe(0);
    expect(index.viewerIndexByKey.get("IMG:2")).toBe(1);
    expect(index.viewerIndexByKey.get("IMG:3")).toBe(2);
  });

  it("honors explicit richText/XML refs and advances fallback counters past them", () => {
    const items: RenderItem[] = [
      userItem("u1", {
        images: [
          { data: "explicit", mimeType: "image/png" },
          { data: "fallback", mimeType: "image/png" },
        ],
        citations: [
          { kind: "IMG", ref: 5, imageIndex: 1, path: "/tmp/shot.png", dims: { w: 800, h: 600 } },
        ],
      }),
    ];
    const index = buildSessionCitationIndex(items);
    const explicit = resolveCitation(index, "IMG", 5);
    const fallback = resolveCitation(index, "IMG", 6);
    expect(explicit?.image?.src).toBe("data:image/png;base64,explicit");
    expect(explicit?.path).toBe("/tmp/shot.png");
    expect(explicit?.dims).toEqual({ w: 800, h: 600 });
    expect(fallback?.image?.src).toBe("data:image/png;base64,fallback");
    expect(resolveCitation(index, "IMG", 1)).toBeNull();
    expect(index.viewerImages.map((v) => v.label)).toEqual(["Image #5", "Image #6"]);
  });

  it("resolves VID, ATT (with 10-line / 600-char truncation), documents, and MDL citations", () => {
    const longPaste = Array.from({ length: 14 }, (_, i) => `line ${i + 1}`).join("\r\n");
    const items: RenderItem[] = [
      userItem("u1", {
        documents: [{ name: "spec.pdf", path: "/docs/spec.pdf" }],
        citations: [
          { kind: "VID", ref: 2, path: "/tmp/demo.mp4", dims: { w: 1280, h: 720 } },
          { kind: "ATT", ref: 1, content: longPaste },
          { kind: "MDL", ref: 1, label: "Claude Opus", agent: "m1", selector: "anthropic/claude-opus" },
        ],
      }),
    ];
    const index = buildSessionCitationIndex(items);

    const vid = resolveCitation(index, "VID", 2);
    expect(vid?.label).toBe("Video #2");
    expect(vid?.dims).toEqual({ w: 1280, h: 720 });
    expect(vid?.path).toBe("/tmp/demo.mp4");

    const att1 = resolveCitation(index, "ATT", 1);
    expect(att1?.label).toBe("Attachment #1");
    expect(att1?.lineCount).toBe(14);
    expect(att1?.previewText).toContain("line 10");
    expect(att1?.previewText).not.toContain("line 11");
    expect(att1?.previewText).toContain("… 4 more lines");

    const att2 = resolveCitation(index, "ATT", 2);
    expect(att2?.label).toBe("spec.pdf");
    expect(att2?.path).toBe("/docs/spec.pdf");

    const mdl = resolveCitation(index, "MDL", 1);
    expect(mdl?.label).toBe("Claude Opus");
    expect(mdl?.agent).toBe("m1");
    expect(mdl?.selector).toBe("anthropic/claude-opus");
  });

  it("truncates single-line ATT content at 600 chars", () => {
    const bigLine = "a".repeat(800);
    const index = buildSessionCitationIndex([
      userItem("u1", { citations: [{ kind: "ATT", ref: 1, content: bigLine }] }),
    ]);
    const att = resolveCitation(index, "ATT", 1);
    expect(att?.lineCount).toBe(1);
    expect(att?.previewText?.startsWith("a".repeat(600))).toBe(true);
    expect(att?.previewText).toContain("… 1 more line");
  });
});
