import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  deleteSessionFiles,
  findActiveLineageLeafForId,
  findLineageLeaf,
  findNewestSessionFile,
  resolveSessionLocation,
  sessionFileStamp,
  unarchiveSession,
} from "./archive";

const SESSION_ID = "019faeab-cc7b-7000-8bfc-67242a2869d8";
const FILE_NAME = `2026-07-29T16-18-42-427Z_${SESSION_ID}.jsonl`;
const LINEAGE = "omp-ui--proj--11111111-2222-3333-4444-555555555555";
const CONTENTS = '{"type":"session","version":3}\n';

const roots: { sessionsRoot: string; archiveRoot: string; base: string }[] = [];

function mkRoots() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-arch-"));
  const sessionsRoot = path.join(base, "agent", "sessions");
  const archiveRoot = path.join(base, "agent", "archive", "sessions");
  fs.mkdirSync(sessionsRoot, { recursive: true });
  fs.mkdirSync(archiveRoot, { recursive: true });
  roots.push({ sessionsRoot, archiveRoot, base });
  return { sessionsRoot, archiveRoot };
}

afterEach(() => {
  for (const { base } of roots.splice(0)) fs.rmSync(base, { recursive: true, force: true });
});

function writeActive(sessionsRoot: string, name = FILE_NAME, contents = CONTENTS): string {
  const dir = path.join(sessionsRoot, LINEAGE);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, contents);
  return file;
}

function writeArchived(archiveRoot: string, contents: Buffer | string = CONTENTS): string {
  const dir = path.join(archiveRoot, LINEAGE);
  fs.mkdirSync(dir, { recursive: true });
  const gz = path.join(dir, `${FILE_NAME}.gz`);
  const payload = typeof contents === "string" ? zlib.gzipSync(Buffer.from(contents)) : contents;
  fs.writeFileSync(gz, payload);
  return gz;
}

function writeLineageSession(
  dir: string,
  stamp: string,
  id: string,
  parentSession?: string,
  mtimeMs?: number,
): string {
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${stamp}_${id}.jsonl`);
  const header: Record<string, unknown> = { type: "session", version: 3, id };
  if (parentSession !== undefined) header.parentSession = parentSession;
  fs.writeFileSync(filePath, `${JSON.stringify(header)}\n`);
  if (mtimeMs !== undefined) {
    const time = new Date(mtimeMs);
    fs.utimesSync(filePath, time, time);
  }
  return filePath;
}

function writeArchivedGz(
  archiveRoot: string,
  stamp: string,
  id: string,
  contents = CONTENTS,
): string {
  const dir = path.join(archiveRoot, LINEAGE);
  fs.mkdirSync(dir, { recursive: true });
  const gz = path.join(dir, `${stamp}_${id}.jsonl.gz`);
  fs.writeFileSync(gz, zlib.gzipSync(Buffer.from(contents)));
  return gz;
}

describe("lineage leaf resolution (#1806)", () => {
  it("follows parentSession to a descendant even when the ancestor mtime is newer", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const a = writeLineageSession(
      dir,
      "2026-12-13T17-21-50-960Z",
      "aaaa",
      undefined,
      Date.parse("2026-12-14T00:00:00.000Z"),
    );
    const b = writeLineageSession(
      dir,
      "2026-12-13T17-22-00-000Z",
      "bbbb",
      a,
      Date.parse("2026-12-13T17-22:00.000Z"),
    );

    expect(await findLineageLeaf(a)).toBe(b);
    expect(await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, "aaaa")).toEqual({
      where: "active",
      filePath: b,
    });
  });

  it("walks A -> B -> C to the deepest leaf", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const a = writeLineageSession(dir, "2026-12-13T17-21-50-960Z", "aaaa");
    const b = writeLineageSession(dir, "2026-12-13T17-22-00-000Z", "bbbb", a);
    const c = writeLineageSession(dir, "2026-12-13T17-22-30-000Z", "cccc", b);

    expect(await findLineageLeaf(a)).toBe(c);
    expect(await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, "aaaa")).toEqual({
      where: "active",
      filePath: c,
    });
  });

  it("chooses the newer sibling leaf by filename stamp", async () => {
    const { sessionsRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const a = writeLineageSession(dir, "2026-12-13T17-21-50-960Z", "aaaa");
    const stampB = "2026-12-13T17-22-00-000Z";
    const b = writeLineageSession(dir, stampB, "bbbb", a, 3_000);
    const c = writeLineageSession(dir, "2026-12-13T17-22-30-000Z", "cccc", a, 1_000);

    expect(sessionFileStamp(b)).toBe(stampB);
    expect(await findLineageLeaf(a)).toBe(c);
  });

  it("breaks equal sibling stamps by newer mtime, then filename", async () => {
    const { sessionsRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const root = writeLineageSession(dir, "2026-12-13T17-21-50-960Z", "root");
    const stamp = "2026-12-13T17-22-00-000Z";
    const zzzz = writeLineageSession(dir, stamp, "zzzz", root, 1_000);
    const aaaa = writeLineageSession(dir, stamp, "aaaa", root, 2_000);

    expect(await findLineageLeaf(root)).toBe(aaaa);

    const sameTime = new Date(1_500);
    fs.utimesSync(zzzz, sameTime, sameTime);
    fs.utimesSync(aaaa, sameTime, sameTime);
    expect(await findLineageLeaf(root)).toBe(zzzz);
  });

  it("active descendant beats an exact archived ancestor", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const archivedA = writeArchivedGz(archiveRoot, "2026-12-13T17-21-50-960Z", "aaaa");
    const b = writeLineageSession(dir, "2026-12-13T17-22-00-000Z", "bbbb", archivedA);

    expect(await findActiveLineageLeafForId(dir, "aaaa")).toBe(b);
    expect(await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, "aaaa")).toEqual({
      where: "active",
      filePath: b,
    });
  });

  it("ignores a parentSession that points into another lineage dir", async () => {
    const { sessionsRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const otherDir = path.join(sessionsRoot, "omp-ui--other--99999999-8888-7777-6666-555555555555");
    const outside = writeLineageSession(otherDir, "2026-12-13T17-20-00-000Z", "xxxx");
    const root = writeLineageSession(dir, "2026-12-13T17-21-50-960Z", "aaaa");
    const forkCopy = writeLineageSession(dir, "2026-12-13T17-22-00-000Z", "cccc", outside);

    expect(await findLineageLeaf(forkCopy)).toBe(forkCopy);
    expect(await findLineageLeaf(root)).toBe(root);
    expect(await findActiveLineageLeafForId(dir, "cccc")).toBe(forkCopy);
  });

  it("terminates cycles and self-parent links safely", async () => {
    const { sessionsRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const selfPath = path.join(dir, "2026-12-13T17-21-50-960Z_ssss.jsonl");
    writeLineageSession(dir, "2026-12-13T17-21-50-960Z", "ssss", selfPath);

    const aPath = path.join(dir, "2026-12-13T17-22-00-000Z_aaaa.jsonl");
    const bPath = path.join(dir, "2026-12-13T17-22-01-000Z_bbbb.jsonl");
    writeLineageSession(dir, "2026-12-13T17-22-00-000Z", "aaaa", bPath);
    writeLineageSession(dir, "2026-12-13T17-22-01-000Z", "bbbb", aPath);

    expect(await findLineageLeaf(selfPath)).toBe(selfPath);
    expect(await findLineageLeaf(aPath)).toBe(aPath);
    expect(await findActiveLineageLeafForId(dir, "ssss")).toBe(selfPath);
    expect(await findActiveLineageLeafForId(dir, "aaaa")).toBe(aPath);
    expect(await findActiveLineageLeafForId(dir, "missing")).toBeNull();
  });

  it("returns null when findLineageLeaf is given a missing file", async () => {
    const { sessionsRoot } = mkRoots();
    const missing = path.join(sessionsRoot, LINEAGE, "2026-12-13T17-21-50-960Z_aaaa.jsonl");
    expect(await findLineageLeaf(missing)).toBeNull();
  });
});

describe("resolveSessionLocation", () => {
  it("finds the exact active file by session id", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const file = writeActive(sessionsRoot);
    const loc = await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, SESSION_ID);
    expect(loc).toEqual({ where: "active", filePath: file });
  });

  it("finds the exact archived gz by session id", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const gz = writeArchived(archiveRoot);
    const loc = await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, SESSION_ID);
    expect(loc).toEqual({ where: "archived", filePath: gz });
  });

  it("adopts the newest active file when the id is stale or absent", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const file = writeActive(sessionsRoot);
    for (const id of ["stale-id", null]) {
      const loc = await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, id);
      expect(loc).toEqual({ where: "active", filePath: file });
    }
  });

  it("falls back to the newest archived file when nothing is active", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const gz = writeArchived(archiveRoot);
    const loc = await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, null);
    expect(loc).toEqual({ where: "archived", filePath: gz });
  });

  it("reports missing when neither side has anything", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const loc = await resolveSessionLocation(sessionsRoot, archiveRoot, LINEAGE, SESSION_ID);
    expect(loc).toEqual({ where: "missing" });
  });
});

describe("findNewestSessionFile", () => {
  it("picks the newest .jsonl by mtime, ignoring .bak and the draft marker", async () => {
    const { sessionsRoot } = mkRoots();
    const dir = path.join(sessionsRoot, LINEAGE);
    const older = writeActive(sessionsRoot, `2026-01-01T00-00-00-000Z_${SESSION_ID}.jsonl`);
    const newer = writeActive(sessionsRoot, FILE_NAME);
    fs.writeFileSync(`${older}.123.bak`, "orphan");
    fs.writeFileSync(path.join(dir, ".draft-only-session"), "");
    const past = new Date("2026-01-02T00:00:00Z");
    const now = new Date("2026-07-01T00:00:00Z");
    fs.utimesSync(older, past, past);
    fs.utimesSync(newer, now, now);
    fs.utimesSync(`${older}.123.bak`, new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T00:00:00Z"));

    expect(await findNewestSessionFile(dir)).toBe(newer);
  });

  it("returns null for a missing dir", async () => {
    const { sessionsRoot } = mkRoots();
    expect(await findNewestSessionFile(path.join(sessionsRoot, "nope"))).toBeNull();
  });
});

describe("unarchiveSession", () => {
  it("restores the .jsonl, removes the gz, and moves artifacts back", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const gz = writeArchived(archiveRoot);
    const name = path.basename(gz, ".jsonl.gz");
    const archivedArtifacts = path.join(archiveRoot, LINEAGE, name);
    fs.mkdirSync(archivedArtifacts, { recursive: true });
    fs.writeFileSync(path.join(archivedArtifacts, "__advisor.jsonl"), "advisor");

    const restored = await unarchiveSession(sessionsRoot, archiveRoot, LINEAGE, SESSION_ID);

    expect(restored).toBe(path.join(sessionsRoot, LINEAGE, FILE_NAME));
    expect(fs.readFileSync(restored, "utf8")).toBe(CONTENTS);
    expect(fs.existsSync(gz)).toBe(false);
    expect(
      fs.readFileSync(path.join(sessionsRoot, LINEAGE, name, "__advisor.jsonl"), "utf8"),
    ).toBe("advisor");
    expect(fs.existsSync(archivedArtifacts)).toBe(false);
  });

  it("restores without an artifacts dir", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    writeArchived(archiveRoot);
    const restored = await unarchiveSession(sessionsRoot, archiveRoot, LINEAGE, SESSION_ID);
    expect(fs.readFileSync(restored, "utf8")).toBe(CONTENTS);
  });

  it("throws on a corrupt gz and leaves the archive in place", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const gz = writeArchived(archiveRoot, Buffer.from("not gzip data"));
    await expect(
      unarchiveSession(sessionsRoot, archiveRoot, LINEAGE, SESSION_ID),
    ).rejects.toThrow(/corrupt gzip/);
    expect(fs.existsSync(gz)).toBe(true);
    expect(fs.existsSync(path.join(sessionsRoot, LINEAGE, FILE_NAME))).toBe(false);
  });

  it("throws when the archived file is missing", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    await expect(
      unarchiveSession(sessionsRoot, archiveRoot, LINEAGE, SESSION_ID),
    ).rejects.toThrow(/not found/);
  });
});

describe("deleteSessionFiles", () => {
  it("removes the lineage dir from both roots, artifacts included", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const active = writeActive(sessionsRoot);
    const artifacts = path.join(sessionsRoot, LINEAGE, path.basename(active, ".jsonl"));
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, "__advisor.jsonl"), "advisor");
    const gz = writeArchived(archiveRoot);

    const removed = await deleteSessionFiles(sessionsRoot, archiveRoot, LINEAGE);

    expect(removed).toEqual([
      path.join(sessionsRoot, LINEAGE),
      path.join(archiveRoot, LINEAGE),
    ]);
    expect(fs.existsSync(active)).toBe(false);
    expect(fs.existsSync(artifacts)).toBe(false);
    expect(fs.existsSync(gz)).toBe(false);
    // Only the lineage dir goes — the roots themselves are shared with omp.
    expect(fs.existsSync(sessionsRoot)).toBe(true);
    expect(fs.existsSync(archiveRoot)).toBe(true);
  });

  it("reports only the dirs that existed", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    writeArchived(archiveRoot);
    expect(await deleteSessionFiles(sessionsRoot, archiveRoot, LINEAGE)).toEqual([
      path.join(archiveRoot, LINEAGE),
    ]);
  });

  it("is a no-op for an already-vanished lineage", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    expect(await deleteSessionFiles(sessionsRoot, archiveRoot, LINEAGE)).toEqual([]);
  });

  // The name comes from a hand-editable registry and feeds a recursive delete.
  it("throws on a traversal name and touches nothing outside the roots", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const sentinel = path.join(sessionsRoot, "..", "..", "keep-me.txt");
    fs.writeFileSync(sentinel, "precious");
    const evil = `omp-ui--x/../../evil--11111111-2222-3333-4444-555555555555`;

    await expect(deleteSessionFiles(sessionsRoot, archiveRoot, evil)).rejects.toThrow(
      /refusing to delete non-lineage dir name/,
    );
    expect(fs.readFileSync(sentinel, "utf8")).toBe("precious");
  });

  it("throws rather than deleting a plain relative name", async () => {
    const { sessionsRoot, archiveRoot } = mkRoots();
    const dir = path.join(sessionsRoot, "-Documents-Repos-omp-ui");
    fs.mkdirSync(dir, { recursive: true });
    await expect(
      deleteSessionFiles(sessionsRoot, archiveRoot, "-Documents-Repos-omp-ui"),
    ).rejects.toThrow(/refusing to delete/);
    expect(fs.existsSync(dir)).toBe(true);
  });
});
