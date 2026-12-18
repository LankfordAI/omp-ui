import * as fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearDocumentScratch,
  documentScratchDir,
  MAX_DOCUMENT_BYTES,
  readScratchDocument,
  resolveDocument,
  writeImageAttachment,
} from "./documents";
import type { DocumentAttachment } from "./types";

// resolveDocument's data branch writes into the real scratch dir; the sweep
// under test doubles as the fixture teardown.
afterEach(() => clearDocumentScratch());

const PDF = { type: "document" as const, name: "spec.pdf", mimeType: "application/pdf" };

describe("writeImageAttachment", () => {
  it("saves a native prompt image beside the documents, under omp's extension, swept on quit", () => {
    const data = Buffer.from("image bytes must round-trip");
    const file = writeImageAttachment({ type: "image", data: data.toString("base64"), mimeType: "image/jpeg" });
    expect(file.startsWith(documentScratchDir())).toBe(true);
    expect(file.endsWith(".jpg")).toBe(true);
    expect(fs.readFileSync(file)).toEqual(data);
    clearDocumentScratch();
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe("resolveDocument", () => {
  it("writes decoded bytes to a fresh uuid-named .pdf", () => {
    const data = Buffer.from("%PDF-1.4 the bytes must round-trip");
    const file = resolveDocument({ ...PDF, data: data.toString("base64") });
    try {
      expect(file.startsWith(documentScratchDir())).toBe(true);
      expect(file.endsWith(".pdf")).toBe(true);
      expect(fs.readFileSync(file)).toEqual(data);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it("never reuses a name, so two documents sharing a name cannot clobber each other", () => {
    const doc = { ...PDF, data: "AAAA" };
    const a = resolveDocument(doc);
    const b = resolveDocument(doc);
    try {
      expect(a).not.toBe(b);
    } finally {
      fs.rmSync(a, { force: true });
      fs.rmSync(b, { force: true });
    }
  });

  it("refuses bytes over the ceiling without touching the disk", () => {
    // base64Bytes is length arithmetic: just over 20 MB of decoded bytes.
    const doc: DocumentAttachment = {
      ...PDF,
      data: "A".repeat(Math.ceil(((MAX_DOCUMENT_BYTES + 1) / 3) * 4)),
    };
    expect(() => resolveDocument(doc)).toThrow(/over the 20 MB document limit/);
    expect(fs.existsSync(documentScratchDir())).toBe(false);
  });

  it("accepts an existing path verbatim — the rewind re-attach re-upload path", () => {
    const dir = fs.mkdtempSync(`${documentScratchDir()}-probe-`);
    try {
      const target = `${dir}/kept.pdf`;
      fs.writeFileSync(target, "%PDF");
      expect(resolveDocument({ ...PDF, path: target })).toBe(target);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a swept path instead of silently prompting with a dead reference", () => {
    expect(() => resolveDocument({ ...PDF, path: "/tmp/omp-ui-attach/gone.pdf" })).toThrow(
      "document not found: /tmp/omp-ui-attach/gone.pdf",
    );
  });

  it("treats both-or-neither data/path as a caller bug", () => {
    expect(() => resolveDocument({ ...PDF })).toThrow("document attachment needs exactly one of data/path");
    expect(() => resolveDocument({ ...PDF, data: "AAAA", path: "/tmp/x.pdf" })).toThrow(
      "document attachment needs exactly one of data/path",
    );
  });

  it("writes a video under its own extension so omp's read tool decodes it (issue #1310)", () => {
    const data = Buffer.from("ftypisom fake mp4 bytes");
    for (const [mimeType, extension] of [
      ["video/mp4", ".mp4"],
      ["video/webm", ".webm"],
      ["video/quicktime", ".mov"],
    ] as const) {
      const file = resolveDocument({
        type: "document",
        name: "clip",
        mimeType,
        data: data.toString("base64"),
      });
      try {
        expect(file.endsWith(extension)).toBe(true);
        expect(fs.readFileSync(file)).toEqual(data);
      } finally {
        fs.rmSync(file, { force: true });
      }
    }
  });

  it("writes audio attachments under omp's 10 supported extensions and round-trips scratch reads (#1820)", () => {
    const data = Buffer.from("RIFF fake audio bytes");
    for (const [mimeType, extension] of [
      ["audio/mpeg", ".mp3"],
      ["audio/mp3", ".mp3"],
      ["audio/wav", ".wav"],
      ["audio/x-wav", ".wav"],
      ["audio/mp4", ".m4a"],
      ["audio/x-m4a", ".m4a"],
      ["audio/ogg", ".ogg"],
      ["audio/opus", ".opus"],
      ["audio/flac", ".flac"],
      ["audio/aac", ".aac"],
      ["audio/aiff", ".aiff"],
      ["audio/x-ms-wma", ".wma"],
    ] as const) {
      const file = resolveDocument({
        type: "document",
        name: "clip",
        mimeType,
        data: data.toString("base64"),
      });
      try {
        expect(file.endsWith(extension)).toBe(true);
        expect(readScratchDocument(file)).toBe(data.toString("base64"));
      } finally {
        fs.rmSync(file, { force: true });
      }
    }
  });

  it("keeps an unknown mime on the pdf extension", () => {
    const file = resolveDocument({ type: "document", name: "x", mimeType: "application/zip", data: "AAAA" });
    try {
      expect(file.endsWith(".pdf")).toBe(true);
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe("readScratchDocument", () => {
  it("round-trips a materialized document's bytes", () => {
    const data = Buffer.from("%PDF-1.4 stashed").toString("base64");
    expect(readScratchDocument(resolveDocument({ ...PDF, data }))).toBe(data);
  });

  it("round-trips a materialized video's bytes (issue #1310)", () => {
    const data = Buffer.from("ftypisom video bytes").toString("base64");
    expect(
      readScratchDocument(resolveDocument({ type: "document", name: "clip.mp4", mimeType: "video/mp4", data })),
    ).toBe(data);
  });

  it("refuses a scratch-dir file whose extension is not an accepted attachment type", () => {
    fs.mkdirSync(documentScratchDir(), { recursive: true });
    const smuggled = `${documentScratchDir()}/secret.txt`;
    fs.writeFileSync(smuggled, "not an attachment");
    try {
      expect(() => readScratchDocument(smuggled)).toThrow("not an attached document");
    } finally {
      fs.rmSync(smuggled, { force: true });
    }
  });

  it("refuses a file outside the scratch dir, even through a symlink", () => {
    const dir = fs.mkdtempSync(`${documentScratchDir()}-probe-`);
    fs.mkdirSync(documentScratchDir(), { recursive: true });
    try {
      const outside = `${dir}/secret.pdf`;
      fs.writeFileSync(outside, "%PDF");
      expect(() => readScratchDocument(outside)).toThrow("not an attached document");
      const link = `${documentScratchDir()}/link.pdf`;
      fs.symlinkSync(outside, link);
      expect(() => readScratchDocument(link)).toThrow("not an attached document");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("names a swept file as not found", () => {
    expect(() => readScratchDocument(`${documentScratchDir()}/gone.pdf`)).toThrow("document not found");
  });
});

describe("clearDocumentScratch", () => {
  it("removes the whole scratch dir and survives a missing one", () => {
    const doc = { ...PDF, data: "AAAA" };
    const file = resolveDocument(doc);
    expect(fs.existsSync(file)).toBe(true);
    clearDocumentScratch();
    expect(fs.existsSync(documentScratchDir())).toBe(false);
    expect(() => clearDocumentScratch()).not.toThrow();
  });
});
