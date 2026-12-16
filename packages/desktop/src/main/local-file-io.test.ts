import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_CHECK_PROJECT_FILES, MAX_EDITOR_FILE_BYTES, PREVIEW_CAPS } from "@omp-ui/core";
import { checkLocalFilesAtRoot, readLocalFileAtRoot } from "./local-file-io";

const tempDirs: string[] = [];

function makeTempDir(prefix = "omp-local-file-io-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, payloadLength = 0): Buffer {
  const out = Buffer.alloc(12 + payloadLength);
  out.writeUInt32BE(payloadLength, 0);
  out.write(type, 4, "ascii");
  return out;
}

const PNG_PREVIEW = Buffer.concat([PNG_SIG, pngChunk("IHDR", 13), pngChunk("IDAT")]);

function mp4Preview(): Buffer {
  const out = Buffer.alloc(16);
  out.writeUInt32BE(16, 0);
  out.write("ftyp", 4, "ascii");
  out.write("isom", 8, "ascii");
  return out;
}

describe("readLocalFileAtRoot", () => {
  it("reads SVG, Markdown, and unknown text with canonical local:// paths", async () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, "assets"));
    const notes = "notes.txt";
    fs.writeFileSync(path.join(root, "assets", "diagram.svg"), "<svg/>", "utf8");
    fs.writeFileSync(path.join(root, "assets", "README.md"), "# Hi\n", "utf8");
    fs.writeFileSync(path.join(root, "assets", notes), "plain text\n", "utf8");

    const svg = await readLocalFileAtRoot(root, "assets/diagram.svg");
    expect(svg).toMatchObject({
      ok: true,
      kind: "text",
      path: "local://assets/diagram.svg",
      content: "<svg/>",
      size: 6,
    });
    if (svg.ok && svg.kind === "text") expect(svg.mtimeMs).toBeGreaterThan(0);

    const md = await readLocalFileAtRoot(root, "assets/README.md");
    expect(md).toMatchObject({
      ok: true,
      kind: "text",
      path: "local://assets/README.md",
      content: "# Hi\n",
    });

    const text = await readLocalFileAtRoot(root, `assets/${notes}`);
    expect(text).toMatchObject({
      ok: true,
      kind: "text",
      path: `local://assets/${notes}`,
      content: "plain text\n",
    });
  });

  it("reads confirmed media as base64 metadata with family MIME", async () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, "assets"));
    fs.writeFileSync(path.join(root, "assets", "hero.png"), PNG_PREVIEW);
    fs.writeFileSync(path.join(root, "assets", "demo.mp4"), mp4Preview());
    fs.writeFileSync(path.join(root, "assets", "chime.mp3"), Buffer.from("ID3chime", "ascii"));

    const png = await readLocalFileAtRoot(root, "assets/hero.png");
    expect(png).toMatchObject({
      ok: true,
      kind: "bytes",
      path: "local://assets/hero.png",
      metadata: {
        previewKind: "image",
        mime: "image/png",
        animated: false,
        data: PNG_PREVIEW.toString("base64"),
        size: PNG_PREVIEW.length,
      },
    });

    const video = await readLocalFileAtRoot(root, "assets/demo.mp4");
    expect(video).toMatchObject({
      ok: true,
      kind: "bytes",
      metadata: { previewKind: "video", mime: "video/mp4", data: mp4Preview().toString("base64") },
    });

    const audio = await readLocalFileAtRoot(root, "assets/chime.mp3");
    expect(audio).toMatchObject({
      ok: true,
      kind: "bytes",
      metadata: { previewKind: "audio", mime: "audio/mpeg" },
    });
  });

  it("returns unsupported for wrong magic and unknown binary content", async () => {
    const root = makeTempDir();
    fs.writeFileSync(path.join(root, "fake.png"), "plain text", "utf8");
    fs.writeFileSync(path.join(root, "blob.bin"), Buffer.from([0x00, 0x01]));
    fs.writeFileSync(path.join(root, "blob"), Buffer.from([0x41, 0x00]));

    expect(await readLocalFileAtRoot(root, "fake.png")).toMatchObject({
      ok: false,
      reason: "unsupported",
    });
    expect(await readLocalFileAtRoot(root, "blob.bin")).toMatchObject({
      ok: false,
      reason: "unsupported",
    });
    expect(await readLocalFileAtRoot(root, "blob")).toMatchObject({
      ok: false,
      reason: "unsupported",
    });
  });

  it("allows a symlink resolving inside the root and refuses an escape", async () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    fs.mkdirSync(path.join(root, "assets"));
    const hero = path.join(root, "assets", "hero.png");
    fs.writeFileSync(hero, PNG_PREVIEW);
    fs.symlinkSync(hero, path.join(root, "inside-link.png"));
    fs.writeFileSync(path.join(outside, "outside.png"), PNG_PREVIEW);
    fs.symlinkSync(path.join(outside, "outside.png"), path.join(root, "escape.png"));

    const inside = await readLocalFileAtRoot(root, "inside-link.png");
    expect(inside).toMatchObject({ ok: true, kind: "bytes", path: "local://inside-link.png" });

    expect(await readLocalFileAtRoot(root, "escape.png")).toEqual({ ok: false, reason: "outside" });
  });

  it("refuses traversal-shaped and invalid names before filesystem access", async () => {
    const root = makeTempDir();
    const outside = makeTempDir();
    fs.writeFileSync(path.join(outside, "secret.png"), PNG_PREVIEW);
    const invalid = [
      "../secret.png",
      "/etc/passwd",
      "C:secret.png",
      "assets\\hero.png",
      "assets//hero.png",
      "./hero.png",
      "assets/../hero.png",
      "",
      "hero.png?raw=1",
      "hero.png#L1",
      "hero.png\u0000",
    ];
    for (const value of invalid) {
      expect(await readLocalFileAtRoot(root, value), value).toEqual({
        ok: false,
        reason: "outside",
      });
    }
  });

  it("returns not-found and refuses directories, FIFOs, and missing roots", async () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, "folder.png"));

    expect(await readLocalFileAtRoot(root, "missing.png")).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(await readLocalFileAtRoot(root, "folder.png")).toEqual({
      ok: false,
      reason: "not-file",
    });
    if (process.platform !== "win32") {
      const fifo = path.join(root, "pipe.png");
      execFileSync("mkfifo", [fifo]);
      expect(await readLocalFileAtRoot(root, "pipe.png")).toEqual({
        ok: false,
        reason: "not-file",
      });
    }
    expect(await readLocalFileAtRoot(path.join(root, "absent"), "hero.png")).toEqual({
      ok: false,
      reason: "not-found",
    });
  });

  it("enforces text and per-kind media caps", async () => {
    const root = makeTempDir();
    const cases = [
      { name: "huge.md", format: "markdown" as const, cap: MAX_EDITOR_FILE_BYTES, seed: "# hi\n" },
      { name: "huge.txt", format: "text" as const, cap: MAX_EDITOR_FILE_BYTES, seed: "text\n" },
      { name: "big.png", format: "image" as const, cap: PREVIEW_CAPS.image, seed: PNG_PREVIEW },
      { name: "big.mp4", format: "video" as const, cap: PREVIEW_CAPS.video, seed: mp4Preview() },
      {
        name: "big.mp3",
        format: "audio" as const,
        cap: PREVIEW_CAPS.audio,
        seed: Buffer.from("ID3", "ascii"),
      },
    ];
    for (const entry of cases) {
      const file = path.join(root, entry.name);
      fs.writeFileSync(file, entry.seed);
      const fd = fs.openSync(file, "r+");
      fs.ftruncateSync(fd, entry.cap + 1);
      fs.closeSync(fd);
      expect(await readLocalFileAtRoot(root, entry.name), entry.name).toEqual({
        ok: false,
        reason: "too-large",
        size: entry.cap + 1,
        maxBytes: entry.cap,
        previewKind: entry.format,
      });
    }
  });
});

describe("checkLocalFilesAtRoot", () => {
  it("returns existing regular files in input order, deduped, and filters invalid names", async () => {
    const root = makeTempDir();
    fs.mkdirSync(path.join(root, "sub"));
    fs.writeFileSync(path.join(root, "a.png"), PNG_PREVIEW);
    fs.writeFileSync(path.join(root, "sub", "b.md"), "# b\n", "utf8");
    fs.mkdirSync(path.join(root, "dir.png"));
    const outside = makeTempDir();
    fs.writeFileSync(path.join(outside, "secret.png"), PNG_PREVIEW);
    fs.symlinkSync(path.join(outside, "secret.png"), path.join(root, "escape.png"));

    const values = [
      "a.png",
      "missing.png",
      "a.png",
      "../secret.png",
      "/abs.png",
      "sub/b.md",
      "dir.png",
      "escape.png",
      "sub\\b.md",
    ];
    expect(await checkLocalFilesAtRoot(root, values)).toEqual(["a.png", "sub/b.md"]);
  });

  it("returns an empty subset for a missing root and a symlink inside the root is a match", async () => {
    const root = makeTempDir();
    fs.writeFileSync(path.join(root, "hero.png"), PNG_PREVIEW);
    fs.symlinkSync(path.join(root, "hero.png"), path.join(root, "link.png"));

    expect(await checkLocalFilesAtRoot(path.join(root, "absent"), ["hero.png"])).toEqual([]);
    expect(await checkLocalFilesAtRoot(root, ["link.png", "hero.png"])).toEqual([
      "link.png",
      "hero.png",
    ]);
  });

  it("bounds unique checked candidates by MAX_CHECK_PROJECT_FILES", async () => {
    const root = makeTempDir();
    fs.writeFileSync(path.join(root, "first.png"), PNG_PREVIEW);
    fs.writeFileSync(path.join(root, "beyond.png"), PNG_PREVIEW);
    const batch: string[] = ["first.png"];
    for (let i = 1; i < MAX_CHECK_PROJECT_FILES; i++) {
      batch.push(`missing/file-${i}.png`);
    }
    batch.push("beyond.png");
    expect(await checkLocalFilesAtRoot(root, batch)).toEqual(["first.png"]);
  });
});
