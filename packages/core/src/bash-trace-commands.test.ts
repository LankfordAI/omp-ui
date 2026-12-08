import { describe, expect, it } from "vitest";
import {
  formatBashProgramsTitle,
  parseBashPrograms,
  parseTapeCommands,
  sameBashPrograms,
  type BashProgramEntry,
} from "./bash-trace-commands";

const encoder = new TextEncoder();

function utf8Span(text: string, sub: string, fromChar = 0): [number, number] {
  const idx = text.indexOf(sub, fromChar);
  if (idx < 0) throw new Error(`substring not found: ${sub}`);
  const lo = encoder.encode(text.slice(0, idx)).length;
  const hi = lo + encoder.encode(sub).length;
  return [lo, hi];
}

describe("parseBashPrograms", () => {
  it("extracts multi-program pipeline with non-ASCII UTF-8 byte offsets in start order", () => {
    const script = `echo "café — résumé" && /usr/bin/rg "über" src | sed 's/a/b/' | python3 -c "print(1)"`;
    const [rgLo, rgHi] = utf8Span(script, `/usr/bin/rg "über" src`);
    const [rgWordLo, rgWordHi] = utf8Span(script, `/usr/bin/rg`);
    const [sedLo, sedHi] = utf8Span(script, `sed 's/a/b/'`);
    const [sedWordLo, sedWordHi] = utf8Span(script, `sed`);
    const [pyLo, pyHi] = utf8Span(script, `python3 -c "print(1)"`);
    const [pyWordLo, pyWordHi] = utf8Span(script, `python3`);
    const [echoLo, echoHi] = utf8Span(script, `echo "café — résumé"`);

    const details = {
      trace: {
        v: 1,
        seq: 12,
        t_ns: 450_000_000,
        status: 0,
        script,
        units: [
          {
            at: 0,
            line: 1,
            nodes: [
              // Builtin (intrinsic) — must be excluded
              { k: "simple", lo: echoLo, hi: echoHi, state: "ok", res: "intrinsic", at: 1_000_000, ns: 500_000, st: 0 },
              // Deliberately out of startMs order in AST
              { k: "simple", lo: pyLo, hi: pyHi, state: "fail", res: "external", at: 200_000_000, ns: 150_000_000, st: 2 },
              { k: "word", p: 1, lo: pyWordLo, hi: pyWordHi, state: "ok" },
              { k: "simple", lo: rgLo, hi: rgHi, state: "ok", res: "native", at: 10_000_000, ns: 45_000_000, st: 0 },
              { k: "word", p: 3, lo: rgWordLo, hi: rgWordHi, state: "ok" },
              { k: "simple", lo: sedLo, hi: sedHi, state: "running", res: "external", at: 60_000_000, live: 1 },
              { k: "word", p: 5, lo: sedWordLo, hi: sedWordHi, state: "ok" },
            ],
          },
        ],
      },
    };

    const result = parseBashPrograms(details);
    expect(result).toEqual<BashProgramEntry[]>([
      {
        name: "rg",
        command: `/usr/bin/rg "über" src`,
        startMs: 10,
        durationMs: 45,
        exitCode: 0,
        state: "ok",
      },
      {
        name: "sed",
        command: `sed 's/a/b/'`,
        startMs: 60,
        state: "running",
      },
      {
        name: "python3",
        command: `python3 -c "print(1)"`,
        startMs: 200,
        durationMs: 150,
        exitCode: 2,
        state: "fail",
      },
    ]);
  });

  it("filters out callout units, functions, intrinsics, none, pending, and skipped nodes", () => {
    const script = "myfn && cd /tmp && X=1 && git status && ls && rm -f x";
    const [fnLo, fnHi] = utf8Span(script, "myfn");
    const [cdLo, cdHi] = utf8Span(script, "cd /tmp");
    const [xLo, xHi] = utf8Span(script, "X=1");
    const [gitLo, gitHi] = utf8Span(script, "git status");
    const [gitWLo, gitWHi] = utf8Span(script, "git");
    const [lsLo, lsHi] = utf8Span(script, "ls");
    const [rmLo, rmHi] = utf8Span(script, "rm -f x");

    const result = parseBashPrograms({
      trace: {
        v: 1,
        seq: 5,
        t_ns: 100_000_000,
        script,
        units: [
          {
            at: 0,
            line: 1,
            nodes: [
              { k: "simple", lo: fnLo, hi: fnHi, state: "ok", res: "function", at: 1_000_000 },
              { k: "simple", lo: cdLo, hi: cdHi, state: "ok", res: "intrinsic", at: 2_000_000 },
              { k: "simple", lo: xLo, hi: xHi, state: "ok", res: "none", at: 3_000_000 },
              { k: "simple", lo: gitLo, hi: gitHi, state: "ok", res: "external", at: 4_000_000, ns: 12_000_000, st: 0, runs: 3 },
              { k: "word", p: 3, lo: gitWLo, hi: gitWHi, state: "ok" },
              { k: "simple", lo: lsLo, hi: lsHi, state: "pending", res: "external", at: 5_000_000 },
              { k: "simple", lo: rmLo, hi: rmHi, state: "skipped", res: "external", at: 6_000_000 },
            ],
          },
          {
            at: 0,
            line: 1,
            callout: true,
            nodes: [
              { k: "simple", lo: gitLo, hi: gitHi, state: "ok", res: "external", at: 7_000_000, ns: 1_000_000, st: 0 },
            ],
          },
        ],
      },
    });

    expect(result).toEqual<BashProgramEntry[]>([
      {
        name: "git",
        command: "git status",
        startMs: 4,
        durationMs: 12,
        exitCode: 0,
        state: "ok",
        runs: 3,
      },
    ]);
  });

  it("returns empty array for missing or malformed trace", () => {
    expect(parseBashPrograms(undefined)).toEqual([]);
    expect(parseBashPrograms({})).toEqual([]);
    expect(parseBashPrograms({ trace: { script: 123, units: [] } })).toEqual([]);
  });
});

describe("formatBashProgramsTitle", () => {
  it("returns undefined for empty or single-program sequences", () => {
    expect(formatBashProgramsTitle([])).toBeUndefined();
    expect(
      formatBashProgramsTitle([{ name: "rg", command: "rg foo", startMs: 0, state: "ok" }]),
    ).toBeUndefined();
    expect(
      formatBashProgramsTitle([
        { name: "rg", command: "rg foo", startMs: 0, state: "ok" },
        { name: "rg", command: "rg bar", startMs: 10, state: "ok" },
      ]),
    ).toBeUndefined();
  });

  it("collapses consecutive repeats and formats 2–4 distinct groups", () => {
    expect(
      formatBashProgramsTitle([
        { name: "rg", command: "rg a", startMs: 0, state: "ok" },
        { name: "rg", command: "rg b", startMs: 5, state: "ok" },
        { name: "rg", command: "rg c", startMs: 10, state: "ok" },
        { name: "sed", command: "sed s/a/b/", startMs: 20, state: "ok" },
        { name: "python3", command: "python3 x.py", startMs: 30, state: "ok" },
      ]),
    ).toBe("rg ×3 · sed · python3");
  });

  it("truncates more than 4 consecutive groups with +N", () => {
    expect(
      formatBashProgramsTitle([
        { name: "rg", command: "rg a", startMs: 0, state: "ok" },
        { name: "sed", command: "sed x", startMs: 1, state: "ok" },
        { name: "awk", command: "awk y", startMs: 2, state: "ok" },
        { name: "sort", command: "sort", startMs: 3, state: "ok" },
        { name: "uniq", command: "uniq", startMs: 4, state: "ok" },
      ]),
    ).toBe("rg · sed · awk · +2");
  });
});

describe("parseTapeCommands", () => {
  it("parses valid TspTapeCommand entries and skips malformed ones", () => {
    expect(
      parseTapeCommands([
        { t0: 1000, t1: 1250, state: "ok", name: "rg", label: "rg   foo\nbar", runs: 2 },
        { t0: 1300, state: "run", name: "python3", label: "python3 test.py" },
        { t0: 1400, t1: 1500, state: "err", label: "false" },
        { t0: "bad", state: "ok", label: "nope" },
      ]),
    ).toEqual<BashProgramEntry[]>([
      { name: "rg", command: "rg foo bar", startMs: 1000, durationMs: 250, state: "ok", runs: 2 },
      { name: "python3", command: "python3 test.py", startMs: 1300, state: "running" },
      { command: "false", startMs: 1400, durationMs: 100, state: "fail" },
    ]);
  });
});

describe("sameBashPrograms", () => {
  it("compares program arrays structurally", () => {
    const a: BashProgramEntry[] = [
      { name: "rg", command: "rg foo", startMs: 10, durationMs: 20, exitCode: 0, state: "ok" },
    ];
    const b: BashProgramEntry[] = [
      { name: "rg", command: "rg foo", startMs: 10, durationMs: 20, exitCode: 0, state: "ok" },
    ];
    const c: BashProgramEntry[] = [
      { name: "rg", command: "rg foo", startMs: 10, durationMs: 25, exitCode: 0, state: "ok" },
    ];
    expect(sameBashPrograms(a, b)).toBe(true);
    expect(sameBashPrograms(a, c)).toBe(false);
    expect(sameBashPrograms(undefined, undefined)).toBe(true);
    expect(sameBashPrograms(a, undefined)).toBe(false);
  });
});
