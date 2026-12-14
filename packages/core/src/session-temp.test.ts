import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CRASH_LEFTOVER_MAX_AGE_MS,
  OMP_UI_LEFTOVER_PREFIXES,
  ORPHAN_DEAD_PID_GRACE_MS,
  SCRATCH_FILE_MAX_AGE_MS,
  SESSION_TEMP_DIR_RE,
  TempSweep,
  ensureSessionTempDir,
  pruneScratchFiles,
  removeCanonicalSessionTempPath,
  removeSessionTempDir,
  sessionTempChildEnv,
  sessionTempDirName,
  sessionTempDirPath,
  supportsSessionTempIsolation,
  sweepTempRoot,
} from "./session-temp";

const tmpRoots: string[] = [];

function makeTmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-temp-test-"));
  tmpRoots.push(dir);
  return dir;
}

function setMtime(target: string, mtimeMs: number): void {
  const sec = mtimeMs / 1000;
  fs.utimesSync(target, sec, sec);
}

afterEach(() => {
  for (const dir of tmpRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("sessionTempDirName & sessionTempDirPath", () => {
  it("produces a short deterministic ou-<12hex> leaf per lineageDir", () => {
    const lineage = "omp-ui--very-long-project-name--11111111-2222-3333-4444-555555555555";
    const name1 = sessionTempDirName(lineage);
    const name2 = sessionTempDirName(lineage);
    const other = sessionTempDirName("omp-ui--other--aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");

    expect(name1).toBe(name2);
    expect(name1).not.toBe(other);
    expect(SESSION_TEMP_DIR_RE.test(name1)).toBe(true);
    expect(name1.length).toBe(15); // "ou-" + 12 hex

    const root = makeTmpRoot();
    const full = sessionTempDirPath(lineage, root);
    expect(path.dirname(full)).toBe(path.resolve(root));
    expect(path.basename(full)).toBe(name1);
    expect(path.relative(root, full).length).toBeLessThan(32);
  });
});

describe("supportsSessionTempIsolation", () => {
  it("enables isolation on POSIX platforms and disables it on win32", () => {
    expect(supportsSessionTempIsolation("linux")).toBe(true);
    expect(supportsSessionTempIsolation("darwin")).toBe(true);
    expect(supportsSessionTempIsolation("win32")).toBe(false);
  });
});

describe("sessionTempChildEnv", () => {
  it("sets TMPDIR on POSIX platforms", () => {
    expect(sessionTempChildEnv("/tmp/ou-0123456789ab", "linux")).toEqual({
      TMPDIR: "/tmp/ou-0123456789ab",
    });
    expect(sessionTempChildEnv("/var/folders/x/ou-0123456789ab", "darwin")).toEqual({
      TMPDIR: "/var/folders/x/ou-0123456789ab",
    });
  });

  it("returns empty overrides on win32 so inherited TEMP/TMP stay intact", () => {
    expect(sessionTempChildEnv("C:\\Temp\\ou-0123456789ab", "win32")).toEqual({});
  });
});

describe("ensureSessionTempDir & removeSessionTempDir", () => {
  it("creates mode 0o700 dir with .owner metadata and removes it cleanly", async () => {
    const root = makeTmpRoot();
    const lineage = "omp-ui--proj--11111111-2222-3333-4444-555555555555";
    const dir = ensureSessionTempDir(lineage, "host-a", root, 4242);

    expect(fs.existsSync(dir)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    }
    const ownerPath = path.join(dir, ".owner");
    expect(JSON.parse(fs.readFileSync(ownerPath, "utf8"))).toEqual({
      hostId: "host-a",
      pid: 4242,
      lineageDir: lineage,
    });
    if (process.platform !== "win32") {
      expect(fs.statSync(ownerPath).mode & 0o777).toBe(0o600);
    }

    // Write a nested child file to confirm recursive removal.
    fs.writeFileSync(path.join(dir, "omp-worker-stderr-1.log"), "stderr");

    await expect(removeSessionTempDir(lineage, root)).resolves.toBe(true);
    expect(fs.existsSync(dir)).toBe(false);
    // Idempotent when already removed.
    await expect(removeSessionTempDir(lineage, root)).resolves.toBe(true);
  });

  it("refuses non-canonical paths outside confinement", async () => {
    const root = makeTmpRoot();
    const unrelated = path.join(root, "not-ou-dir");
    fs.mkdirSync(unrelated);
    const outside = makeTmpRoot();
    const nested = path.join(root, "sub", "ou-0123456789ab");
    fs.mkdirSync(nested, { recursive: true });

    await expect(removeCanonicalSessionTempPath(unrelated, root)).resolves.toBe(false);
    await expect(removeCanonicalSessionTempPath(outside, root)).resolves.toBe(false);
    await expect(removeCanonicalSessionTempPath(nested, root)).resolves.toBe(false);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(nested)).toBe(true);
  });
});

describe("pruneScratchFiles", () => {
  it("prunes files older than maxAgeMs while keeping fresh files, symlinks, and the parent dir", async () => {
    const root = makeTmpRoot();
    const scratch = path.join(root, "omp-ui-attach");
    fs.mkdirSync(scratch);
    const now = 1_800_000_000_000;

    const oldFile = path.join(scratch, "old.pdf");
    const freshFile = path.join(scratch, "fresh.pdf");
    const outsideTarget = path.join(root, "outside.txt");
    const symlinkEntry = path.join(scratch, "link.pdf");
    fs.writeFileSync(oldFile, "old");
    fs.writeFileSync(freshFile, "fresh");
    fs.writeFileSync(outsideTarget, "keep");
    setMtime(oldFile, now - SCRATCH_FILE_MAX_AGE_MS - 1_000);
    setMtime(freshFile, now - 60_000);
    if (process.platform !== "win32") {
      fs.symlinkSync(outsideTarget, symlinkEntry);
    }

    const removed = await pruneScratchFiles(scratch, SCRATCH_FILE_MAX_AGE_MS, now);
    expect(removed).toEqual([oldFile]);
    expect(fs.existsSync(scratch)).toBe(true);
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(fs.existsSync(freshFile)).toBe(true);
    expect(fs.existsSync(outsideTarget)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.lstatSync(symlinkEntry).isSymbolicLink()).toBe(true);
    }
  });
});

describe("sweepTempRoot", () => {
  it("enforces host/PID ownership, scratch age, leftover prefixes, and symlink exclusions", async () => {
    const root = makeTmpRoot();
    const now = 1_800_000_000_000;

    // 1. Own-host retained session dir -> keep
    const ownRetained = ensureSessionTempDir("lineage-retained", "host-1", root, 100);
    // 2. Own-host unretained session dir -> remove immediately (even fresh)
    const ownUnretained = ensureSessionTempDir("lineage-settled", "host-1", root, 100);
    // 3. Foreign-host live PID -> keep (even if old)
    const foreignLive = ensureSessionTempDir("lineage-foreign-live", "host-2", root, 200);
    setMtime(foreignLive, now - CRASH_LEFTOVER_MAX_AGE_MS - 5_000);
    // 4. Foreign-host dead PID within grace -> keep
    const foreignDeadFresh = ensureSessionTempDir("lineage-foreign-dead-fresh", "host-2", root, 300);
    setMtime(foreignDeadFresh, now - ORPHAN_DEAD_PID_GRACE_MS + 60_000);
    // 5. Foreign-host dead PID past grace -> remove
    const foreignDeadOld = ensureSessionTempDir("lineage-foreign-dead-old", "host-2", root, 301);
    setMtime(foreignDeadOld, now - ORPHAN_DEAD_PID_GRACE_MS - 1_000);
    // 6. Unowned (no .owner) fresh -> keep; old -> remove
    const unownedFresh = path.join(root, "ou-aaaaaaaaaaaa");
    fs.mkdirSync(unownedFresh);
    setMtime(unownedFresh, now - 60_000);
    const unownedOld = path.join(root, "ou-bbbbbbbbbbbb");
    fs.mkdirSync(unownedOld);
    setMtime(unownedOld, now - CRASH_LEFTOVER_MAX_AGE_MS - 1_000);

    // 7. Scratch dirs: old file removed, fresh file kept, dirs themselves kept
    const attachDir = path.join(root, "omp-ui-attach");
    const pasteDir = path.join(root, "omp-ui-paste");
    fs.mkdirSync(attachDir);
    fs.mkdirSync(pasteDir);
    const oldAttach = path.join(attachDir, "old.pdf");
    const freshAttach = path.join(attachDir, "fresh.pdf");
    const oldPaste = path.join(pasteDir, "old.png");
    fs.writeFileSync(oldAttach, "a");
    fs.writeFileSync(freshAttach, "b");
    fs.writeFileSync(oldPaste, "c");
    setMtime(oldAttach, now - SCRATCH_FILE_MAX_AGE_MS - 1_000);
    setMtime(freshAttach, now - 1_000);
    setMtime(oldPaste, now - SCRATCH_FILE_MAX_AGE_MS - 1_000);
    // Make parent dir mtime old to verify Pass C never deletes omp-ui-attach / omp-ui-paste as a whole
    setMtime(attachDir, now - CRASH_LEFTOVER_MAX_AGE_MS * 2);
    setMtime(pasteDir, now - CRASH_LEFTOVER_MAX_AGE_MS * 2);

    // 8. Crashed omp-ui-* leftovers: old removed, fresh kept
    const oldLeftover = path.join(root, `${OMP_UI_LEFTOVER_PREFIXES[0]}stale`);
    const freshLeftover = path.join(root, `${OMP_UI_LEFTOVER_PREFIXES[1]}fresh`);
    fs.mkdirSync(oldLeftover);
    fs.mkdirSync(freshLeftover);
    setMtime(oldLeftover, now - CRASH_LEFTOVER_MAX_AGE_MS - 1_000);
    setMtime(freshLeftover, now - 60_000);

    // 9. Unrelated /tmp entry (even old) -> keep
    const unrelated = path.join(root, "omp-other-tool-123");
    fs.mkdirSync(unrelated);
    setMtime(unrelated, now - CRASH_LEFTOVER_MAX_AGE_MS * 10);

    // 10. Symlink with session temp dir name -> never followed or deleted
    const realTarget = path.join(root, "real-target");
    fs.mkdirSync(realTarget);
    const symlinkSessionDir = path.join(root, "ou-cccccccccccc");
    if (process.platform !== "win32") {
      fs.symlinkSync(realTarget, symlinkSessionDir);
    }

    const res = await sweepTempRoot({
      baseTmpDir: root,
      hostId: "host-1",
      isRetainedLineage: (lineageDir) => lineageDir === "lineage-retained",
      isPidAlive: (pid) => pid === 100 || pid === 200,
      now: () => now,
    });

    expect(new Set(res.removedSessionDirs)).toEqual(
      new Set([ownUnretained, foreignDeadOld, unownedOld]),
    );
    expect(new Set(res.removedScratchFiles)).toEqual(new Set([oldAttach, oldPaste]));
    expect(res.removedLeftovers).toEqual([oldLeftover]);

    expect(fs.existsSync(ownRetained)).toBe(true);
    expect(fs.existsSync(ownUnretained)).toBe(false);
    expect(fs.existsSync(foreignLive)).toBe(true);
    expect(fs.existsSync(foreignDeadFresh)).toBe(true);
    expect(fs.existsSync(foreignDeadOld)).toBe(false);
    expect(fs.existsSync(unownedFresh)).toBe(true);
    expect(fs.existsSync(unownedOld)).toBe(false);
    expect(fs.existsSync(attachDir)).toBe(true);
    expect(fs.existsSync(pasteDir)).toBe(true);
    expect(fs.existsSync(freshAttach)).toBe(true);
    expect(fs.existsSync(oldAttach)).toBe(false);
    expect(fs.existsSync(oldPaste)).toBe(false);
    expect(fs.existsSync(oldLeftover)).toBe(false);
    expect(fs.existsSync(freshLeftover)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(fs.existsSync(realTarget)).toBe(true);
    if (process.platform !== "win32") {
      expect(fs.lstatSync(symlinkSessionDir).isSymbolicLink()).toBe(true);
    }
  });
});

describe("TempSweep", () => {
  it("runs a single-flight boot pass, repeats on interval, and stops after dispose", async () => {
    vi.useFakeTimers();
    try {
      const root = makeTmpRoot();
      const unretained = ensureSessionTempDir("lineage-gone", "host-1", root, 100);
      const onSwept = vi.fn();

      const sweep = new TempSweep({
        baseTmpDir: root,
        hostId: "host-1",
        isRetainedLineage: () => false,
        sweepIntervalMs: 1_000,
        onSwept,
      });

      sweep.start();
      // Wait for boot pass microtasks/fs promises to settle.
      await vi.waitFor(() => {
        expect(onSwept).toHaveBeenCalledTimes(1);
      });
      expect(fs.existsSync(unretained)).toBe(false);

      // Recreate and advance interval to confirm periodic run.
      const recreated = ensureSessionTempDir("lineage-gone-2", "host-1", root, 100);
      vi.advanceTimersByTime(1_000);
      await vi.waitFor(() => {
        expect(onSwept).toHaveBeenCalledTimes(2);
      });
      expect(fs.existsSync(recreated)).toBe(false);

      sweep.dispose();
      const afterDispose = ensureSessionTempDir("lineage-after-dispose", "host-1", root, 100);
      vi.advanceTimersByTime(5_000);
      expect(onSwept).toHaveBeenCalledTimes(2);
      expect(fs.existsSync(afterDispose)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
