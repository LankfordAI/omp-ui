import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalCheckoutKey,
  getArchiveRoot,
  getMarketplacesRegistryPath,
  getOmpDataRoot,
  getSessionsRoot,
  isLineageDirName,
  managedOmpDir,
  managedOmpPath,
  mintLineageDirName,
  normalizeProfileName,
  ompBinaryName,
  resolveOmpBinary,
  resolveProfile,
} from "./paths";

const home = os.homedir();
const tmpDirs: string[] = [];

function mkTmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-paths-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("getSessionsRoot", () => {
  it("defaults to ~/.omp/agent/sessions", () => {
    expect(getSessionsRoot({})).toBe(path.join(home, ".omp", "agent", "sessions"));
  });

  it("honors PI_CONFIG_DIR as a directory name under $HOME", () => {
    expect(getSessionsRoot({ PI_CONFIG_DIR: "custom" })).toBe(
      path.join(home, "custom", "agent", "sessions"),
    );
  });

  it("places named profiles under profiles/<name>", () => {
    expect(getSessionsRoot({ OMP_PROFILE: "work" })).toBe(
      path.join(home, ".omp", "profiles", "work", "agent", "sessions"),
    );
    expect(getSessionsRoot({ PI_PROFILE: "work" })).toBe(
      path.join(home, ".omp", "profiles", "work", "agent", "sessions"),
    );
  });

  it("honors PI_CODING_AGENT_DIR for the default profile", () => {
    expect(getSessionsRoot({ PI_CODING_AGENT_DIR: "/elsewhere/agent" })).toBe(
      path.join(path.resolve("/elsewhere/agent"), "sessions"),
    );
  });

  it("ignores PI_CODING_AGENT_DIR under a named profile", () => {
    expect(
      getSessionsRoot({ OMP_PROFILE: "work", PI_CODING_AGENT_DIR: "/elsewhere/agent" }),
    ).toBe(path.join(home, ".omp", "profiles", "work", "agent", "sessions"));
  });

  it.runIf(process.platform !== "win32")("takes the XDG branch only when the candidate dir exists", () => {
    const xdg = mkTmp();
    const env = { XDG_DATA_HOME: xdg };
    // Candidate missing → default branch.
    expect(getSessionsRoot(env)).toBe(path.join(home, ".omp", "agent", "sessions"));
    // Candidate present → flattened XDG root (no agent/ prefix).
    fs.mkdirSync(path.join(xdg, "omp"), { recursive: true });
    expect(getSessionsRoot(env)).toBe(path.join(xdg, "omp", "sessions"));
  });

  it.runIf(process.platform !== "win32")("uses the profiled XDG candidate under a named profile", () => {
    const xdg = mkTmp();
    const env = { XDG_DATA_HOME: xdg, OMP_PROFILE: "work" };
    expect(getSessionsRoot(env)).toBe(
      path.join(home, ".omp", "profiles", "work", "agent", "sessions"),
    );
    fs.mkdirSync(path.join(xdg, "omp", "profiles", "work"), { recursive: true });
    expect(getSessionsRoot(env)).toBe(path.join(xdg, "omp", "profiles", "work", "sessions"));
  });

  it.runIf(process.platform !== "win32")("skips the XDG branch when PI_CODING_AGENT_DIR overrode the agent dir", () => {
    const xdg = mkTmp();
    fs.mkdirSync(path.join(xdg, "omp"), { recursive: true });
    expect(getSessionsRoot({ XDG_DATA_HOME: xdg, PI_CODING_AGENT_DIR: "/elsewhere" })).toBe(
      path.join(path.resolve("/elsewhere"), "sessions"),
    );
  });
});

  it("keeps the Windows fallback under the omp-compatible profile root", () => {
    expect(getSessionsRoot({}, "win32", "C:\\Users\\alice")).toBe(
      "C:\\Users\\alice\\.omp\\agent\\sessions",
    );
  });

describe("getArchiveRoot", () => {
  it("is the sibling archive/sessions dir", () => {
    expect(getArchiveRoot(path.join("/a", "b", "sessions"))).toBe(
      path.join("/a", "b", "archive", "sessions"),
    );
  });
});

describe("getOmpDataRoot & getMarketplacesRegistryPath", () => {
  it("defaults to ~/.omp and honors PI_CONFIG_DIR and profiles", () => {
    expect(getOmpDataRoot({})).toBe(path.join(home, ".omp"));
    expect(getOmpDataRoot({ PI_CONFIG_DIR: "custom" })).toBe(path.join(home, "custom"));
    expect(getOmpDataRoot({ OMP_PROFILE: "work" })).toBe(
      path.join(home, ".omp", "profiles", "work"),
    );
    expect(getOmpDataRoot({ PI_PROFILE: "work" })).toBe(
      path.join(home, ".omp", "profiles", "work"),
    );
    expect(getMarketplacesRegistryPath({})).toBe(path.join(home, ".omp", "marketplaces.json"));
  });

  it.runIf(process.platform !== "win32")("takes the XDG data root only when the candidate dir exists", () => {
    const xdg = mkTmp();
    const fakeHome = mkTmp();
    const env = { XDG_DATA_HOME: xdg };
    expect(getOmpDataRoot(env, process.platform, fakeHome)).toBe(path.join(fakeHome, ".omp"));
    fs.mkdirSync(path.join(xdg, "omp"), { recursive: true });
    expect(getOmpDataRoot(env, process.platform, fakeHome)).toBe(path.join(xdg, "omp"));
  });

  it.runIf(process.platform !== "win32")("skips XDG when PI_CODING_AGENT_DIR overrides default agent dir", () => {
    const xdg = mkTmp();
    const fakeHome = mkTmp();
    fs.mkdirSync(path.join(xdg, "omp"), { recursive: true });
    expect(
      getOmpDataRoot({ XDG_DATA_HOME: xdg, PI_CODING_AGENT_DIR: path.join(fakeHome, "agent") }, process.platform, fakeHome),
    ).toBe(path.join(fakeHome, ".omp"));
  });

  it.runIf(process.platform !== "win32")("falls back to configRoot marketplaces.json when XDG file is absent", () => {
    const xdg = mkTmp();
    const fakeHome = mkTmp();
    fs.mkdirSync(path.join(xdg, "omp"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".omp"), { recursive: true });
    const legacyPath = path.join(fakeHome, ".omp", "marketplaces.json");
    fs.writeFileSync(legacyPath, JSON.stringify({ version: 1, marketplaces: [] }));
    expect(getMarketplacesRegistryPath({ XDG_DATA_HOME: xdg }, process.platform, fakeHome)).toBe(
      legacyPath,
    );

    const xdgPath = path.join(xdg, "omp", "marketplaces.json");
    fs.writeFileSync(xdgPath, JSON.stringify({ version: 1, marketplaces: [] }));
    expect(getMarketplacesRegistryPath({ XDG_DATA_HOME: xdg }, process.platform, fakeHome)).toBe(
      xdgPath,
    );
  });
});

describe("resolveProfile", () => {
  it("prefers OMP_PROFILE over PI_PROFILE", () => {
    expect(resolveProfile({ OMP_PROFILE: "a", PI_PROFILE: "b" })).toBe("a");
  });

  it("treats an explicitly-empty OMP_PROFILE as the default profile", () => {
    expect(resolveProfile({ OMP_PROFILE: "", PI_PROFILE: "b" })).toBeUndefined();
  });

  it("rejects invalid and Windows-reserved names without throwing", () => {
    expect(resolveProfile({ OMP_PROFILE: "Has Space" })).toBeUndefined();
    expect(resolveProfile({ OMP_PROFILE: "-leading-dash" })).toBeUndefined();
    expect(resolveProfile({ OMP_PROFILE: "con" })).toBeUndefined();
    expect(resolveProfile({ OMP_PROFILE: "lpt1.txt" })).toBeUndefined();
    expect(resolveProfile({ OMP_PROFILE: "a".repeat(65) })).toBeUndefined();
    expect(resolveProfile({ OMP_PROFILE: "valid-name.1_2" })).toBe("valid-name.1_2");
  });
  it("normalizes whitespace and the explicit default sentinel", () => {
    for (const value of [undefined, "", "  ", "default", " default "]) {
      expect(normalizeProfileName(value)).toBeUndefined();
      expect(resolveProfile({ OMP_PROFILE: value })).toBeUndefined();
    }
    expect(normalizeProfileName(" work ")).toBe("work");
    expect(resolveProfile({ OMP_PROFILE: " work " })).toBe("work");
    expect(getSessionsRoot({ OMP_PROFILE: " default " })).toBe(
      path.join(home, ".omp", "agent", "sessions"),
    );
  });

  it.each([".", "..", "work.", "Default", "WORK", "con.txt", "com0", "lpt9.bak", "../work", "a".repeat(65)])(
    "strictly rejects %s while shared resolution remains safe",
    (value) => {
      expect(() => normalizeProfileName(value)).toThrow("Invalid OMP profile");
      expect(resolveProfile({ OMP_PROFILE: value, PI_PROFILE: "valid" })).toBeUndefined();
    },
  );
});

describe("lineage dir names", () => {
  it("mints omp-ui--<slug>--<uuid>", () => {
    const name = mintLineageDirName("/home/user/My Project");
    expect(name).toMatch(/^omp-ui--my-project--[0-9a-f-]{36}$/);
    expect(isLineageDirName(name)).toBe(true);
  });

  it("slugifies mixed case, spaces, and dash runs", () => {
    expect(mintLineageDirName("/x/Foo  Bar--Baz")).toMatch(/^omp-ui--foo-bar-baz--[0-9a-f-]{36}$/);
  });

  it("truncates the slug to 32 chars", () => {
    const name = mintLineageDirName(`/x/${"a".repeat(50)}`);
    const slug = name.slice("omp-ui--".length, name.lastIndexOf("--"));
    expect(slug).toBe("a".repeat(32));
  });

  it("falls back to 'project' for the filesystem root", () => {
    expect(mintLineageDirName("/")).toMatch(/^omp-ui--project--[0-9a-f-]{36}$/);
  });

  it("rejects non-lineage names", () => {
    expect(isLineageDirName("-Documents-Repos-LankfordAI-omp-ui")).toBe(false);
    expect(isLineageDirName("omp-ui--no-uuid-here")).toBe(false);
    expect(isLineageDirName("omp-ui--slug--not-a-uuid-at-all--------")).toBe(false);
  });

  // The predicate gates a recursive delete, so a name that could escape the
  // sessions root must never pass, however well-formed its prefix and suffix.
  it("rejects names containing a path separator", () => {
    const uuid = "11111111-2222-3333-4444-555555555555";
    expect(isLineageDirName(`omp-ui--x/../../etc--${uuid}`)).toBe(false);
    expect(isLineageDirName(`omp-ui--x\\..\\..--${uuid}`)).toBe(false);
    expect(isLineageDirName(`omp-ui--a/b--${uuid}`)).toBe(false);
  });
});

describe("resolveOmpBinary", () => {
  function fixtureOmp(dir: string): string {
    fs.mkdirSync(dir, { recursive: true });
    const bin = path.join(dir, "omp");
    fs.writeFileSync(bin, "#!/bin/sh\n", { mode: 0o755 });
    return bin;
  }

  // Pin the managed dir to a nonexistent tmp path so the default under
  // $HOME (which could exist on a developer machine) never skews these.
  function noManaged(env: Record<string, string> = {}): Record<string, string> {
    return { OMP_UI_INSTALL_DIR: path.join(mkTmp(), "nonexistent"), ...env };
  }

  it("prefers OMP_UI_OMP_PATH over PATH", () => {
    const override = fixtureOmp(path.join(mkTmp(), "override"));
    const onPath = fixtureOmp(path.join(mkTmp(), "onpath"));
    expect(
      resolveOmpBinary(noManaged({ OMP_UI_OMP_PATH: override, PATH: path.dirname(onPath) })),
    ).toBe(override);
  });

  it.runIf(process.platform !== "win32")("finds omp on PATH in order", () => {
    const first = fixtureOmp(path.join(mkTmp(), "a"));
    const second = fixtureOmp(path.join(mkTmp(), "b"));
    const env = noManaged({ PATH: [path.dirname(first), path.dirname(second)].join(path.delimiter) });
    expect(resolveOmpBinary(env)).toBe(first);
  });

  it.runIf(process.platform !== "win32")("skips a nonexistent override and falls through to PATH", () => {
    const onPath = fixtureOmp(path.join(mkTmp(), "onpath"));
    expect(
      resolveOmpBinary(noManaged({ OMP_UI_OMP_PATH: "/nonexistent/omp", PATH: path.dirname(onPath) })),
    ).toBe(onPath);
  });

  it.runIf(process.platform !== "win32")("prefers the app-managed copy over PATH", () => {
    const managed = fixtureOmp(path.join(mkTmp(), "managed"));
    const onPath = fixtureOmp(path.join(mkTmp(), "onpath"));
    // The managed candidate is whatever the env's OMP_UI_INSTALL_DIR says.
    const env = {
      OMP_UI_INSTALL_DIR: path.dirname(managed),
      PATH: path.dirname(onPath),
    };
    expect(resolveOmpBinary(env)).toBe(managed);
  });

  it("lets an explicit OMP_UI_OMP_PATH win over the managed copy", () => {
    const managed = fixtureOmp(path.join(mkTmp(), "managed"));
    const override = fixtureOmp(path.join(mkTmp(), "override"));
    const env = {
      OMP_UI_INSTALL_DIR: path.dirname(managed),
      OMP_UI_OMP_PATH: override,
      PATH: "",
    };
    expect(resolveOmpBinary(env)).toBe(override);
  });

  it.runIf(process.platform !== "win32")("falls back to known install locations when PATH misses", () => {
    const result = resolveOmpBinary(noManaged({ PATH: "" }));
    const fallbacks = [
      path.join(home, ".bun", "bin", "omp"),
      "/usr/local/bin/omp",
      path.join(home, ".local", "bin", "omp"),
    ];
    const expected = fallbacks.find((f) => fs.existsSync(f)) ?? null;
    expect(result).toBe(expected);
  });
});

  it("uses Windows search precedence and semicolon-separated PATH", () => {
    const home = "C:\\Users\\alice";
    const override = "D:\\tools\\override.exe";
    const managed = "C:\\Users\\alice\\AppData\\Local\\omp-ui\\bin\\omp.exe";
    const pathHit = "E:\\first\\omp.exe";
    const existing = new Set([override, managed, pathHit]);
    const exists = (candidate: string): boolean => existing.has(candidate);

    expect(
      resolveOmpBinary(
        { OMP_UI_OMP_PATH: override, PATH: "E:\\first;F:\\second" },
        "win32",
        home,
        exists,
      ),
    ).toBe(override);

    existing.delete(override);
    existing.delete(managed);
    expect(resolveOmpBinary({ PATH: "E:\\first;F:\\second" }, "win32", home, exists)).toBe(
      pathHit,
    );
    expect(resolveOmpBinary({ Path: "E:\\first;F:\\second" }, "win32", home, exists)).toBe(
      pathHit,
    );
  });

  it("does not search Unix fallback locations on Windows", () => {
    const seen: string[] = [];
    resolveOmpBinary({}, "win32", "C:\\Users\\alice", (candidate) => {
      seen.push(candidate);
      return false;
    });
    expect(seen).not.toContain("/usr/local/bin/omp.exe");
    expect(seen.every((candidate) => !candidate.includes(".local\\bin"))).toBe(true);
  });

describe("managedOmpPath", () => {
  it.runIf(process.platform !== "win32")("defaults under the user data home, overridable via OMP_UI_INSTALL_DIR", () => {
    expect(managedOmpPath({})).toBe(
      path.join(home, ".local", "share", "omp-ui", "bin", "omp"),
    );
    expect(managedOmpPath({ OMP_UI_INSTALL_DIR: "/custom/bin" })).toBe(
      path.join("/custom/bin", "omp"),
    );
  });
});

  it("uses omp.exe and LOCALAPPDATA on Windows", () => {
    expect(ompBinaryName("win32")).toBe("omp.exe");
    expect(ompBinaryName("linux")).toBe("omp");
    expect(
      managedOmpPath(
        { LOCALAPPDATA: "D:\\Profiles\\alice\\Local" },
        "win32",
        "C:\\Users\\alice",
      ),
    ).toBe("D:\\Profiles\\alice\\Local\\omp-ui\\bin\\omp.exe");
  });

  it("falls back to the Windows home when LOCALAPPDATA is absent", () => {
    expect(managedOmpDir({}, "win32", "C:\\Users\\alice")).toBe(
      "C:\\Users\\alice\\AppData\\Local\\omp-ui\\bin",
    );
  });

  it("keeps OMP_UI_INSTALL_DIR as the managed-directory override", () => {
    expect(
      managedOmpPath(
        { OMP_UI_INSTALL_DIR: "D:\\omp-bin", LOCALAPPDATA: "C:\\ignored" },
        "win32",
        "C:\\Users\\alice",
      ),
    ).toBe("D:\\omp-bin\\omp.exe");
  });

describe("canonicalCheckoutKey (#1450)", () => {
  it("normalizes POSIX separators and trailing slashes while preserving root", () => {
    expect(canonicalCheckoutKey("/home/dev/repo/", "linux")).toBe("/home/dev/repo");
    expect(canonicalCheckoutKey("/home/dev//repo///", "linux")).toBe("/home/dev/repo");
    expect(canonicalCheckoutKey("/home/dev/a/../repo", "linux")).toBe("/home/dev/repo");
    expect(canonicalCheckoutKey("/", "linux")).toBe("/");
    expect(canonicalCheckoutKey("/Home/Dev/Repo", "linux")).not.toBe("/home/dev/repo");
  });

  it("normalizes win32 separators, trailing slashes, and folds drive/path case", () => {
    expect(canonicalCheckoutKey("C:\\Repo\\", "win32")).toBe("c:/repo");
    expect(canonicalCheckoutKey("c:/repo/", "win32")).toBe("c:/repo");
    expect(canonicalCheckoutKey("C:\\Work\\Sub\\..\\Repo\\\\", "win32")).toBe("c:/work/repo");
  });
});
