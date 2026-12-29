import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { deleteSideQuestionFiles } from "./side-question-delete";

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-btw-delete-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function put(...parts: string[]): string {
  const file = path.join(root, ...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{}");
  return file;
}

describe("deleteSideQuestionFiles", () => {
  it("removes the record and title, leaving the lock, other topics and subagent history", async () => {
    const gone = [
      put("s1", "btw-history", "entry-a.json"),
      put("s1", "btw-history", "entry-a.title"),
    ];
    const kept = [
      put("s1", "btw-history", ".lock"),
      put("s1", "btw-history", "entry-b.json"),
      put("s1", "btw-history", "entry-b.title"),
      put("s1", "btw-history", "sessions", "sub", "entry-a.json"),
      put("s1.jsonl"),
    ];
    expect(await deleteSideQuestionFiles(root, "a")).toBe(true);
    expect(gone.filter((file) => fs.existsSync(file))).toEqual([]);
    expect(kept.filter((file) => !fs.existsSync(file))).toEqual([]);
  });

  it("removes the copy a branched session carries", async () => {
    const copies = [
      put("s1", "btw-history", "entry-a.json"),
      put("s2", "btw-history", "entry-a.json"),
    ];
    expect(await deleteSideQuestionFiles(root, "a")).toBe(true);
    expect(copies.filter((file) => fs.existsSync(file))).toEqual([]);
  });

  it("is false when nothing holds the topic", async () => {
    put("s1", "btw-history", "entry-b.json");
    expect(await deleteSideQuestionFiles(root, "a")).toBe(false);
    expect(await deleteSideQuestionFiles(path.join(root, "absent"), "a")).toBe(false);
  });

  it("rejects an id that is not one path segment", async () => {
    await expect(deleteSideQuestionFiles(root, "../x")).rejects.toThrow("invalid side question id");
  });

  it.skipIf(process.platform === "win32")("does not follow a symlinked btw-history", async () => {
    const outside = put("..", `${path.basename(root)}-outside`, "entry-a.json");
    try {
      fs.mkdirSync(path.join(root, "s1"));
      fs.symlinkSync(path.dirname(outside), path.join(root, "s1", "btw-history"));
      expect(await deleteSideQuestionFiles(root, "a")).toBe(false);
      expect(fs.existsSync(outside)).toBe(true);
    } finally {
      fs.rmSync(path.dirname(outside), { recursive: true, force: true });
    }
  });
});
