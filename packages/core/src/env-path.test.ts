import { describe, expect, it } from "vitest";
import { prependEnvPath, readEnvPath } from "./env-path";

describe("readEnvPath", () => {
  it("reads only exact PATH on POSIX and ignores Path", () => {
    expect(readEnvPath({ PATH: "/usr/bin", Path: "/ignored" }, "linux")).toBe("/usr/bin");
    expect(readEnvPath({ Path: "/ignored" }, "darwin")).toBeUndefined();
    expect(readEnvPath({}, "linux")).toBeUndefined();
  });

  it("reads Path case-insensitively on win32", () => {
    expect(readEnvPath({ Path: "C:\\Windows" }, "win32")).toBe("C:\\Windows");
    expect(readEnvPath({ PATH: "C:\\Windows" }, "win32")).toBe("C:\\Windows");
    expect(readEnvPath({ path: "C:\\Windows" }, "win32")).toBe("C:\\Windows");
  });

  it("joins duplicate case-variants on win32 and returns undefined when empty", () => {
    expect(readEnvPath({ Path: "C:\\a", PATH: "C:\\b", path: "C:\\c" }, "win32")).toBe(
      "C:\\a;C:\\b;C:\\c",
    );
    expect(readEnvPath({ Path: "", PATH: undefined }, "win32")).toBeUndefined();
    expect(readEnvPath({}, "win32")).toBeUndefined();
  });
});

describe("prependEnvPath", () => {
  it("prepends non-empty dirs to PATH on POSIX without touching Path", () => {
    const env: NodeJS.ProcessEnv = { PATH: "/usr/bin", Path: "untouched" };
    const result = prependEnvPath(env, ["", "/opt/a", "/opt/b"], "linux");
    expect(result).toBe(env);
    expect(env).toEqual({ PATH: "/opt/a:/opt/b:/usr/bin", Path: "untouched" });
  });

  it("preserves matched key casing on win32 and skips empty dirs", () => {
    expect(prependEnvPath({ Path: "C:\\a" }, ["", "C:\\omp"], "win32")).toEqual({
      Path: "C:\\omp;C:\\a",
    });
    expect(prependEnvPath({ PATH: "C:\\a" }, ["C:\\omp"], "win32")).toEqual({
      PATH: "C:\\omp;C:\\a",
    });
    expect(prependEnvPath({ path: "C:\\a" }, ["C:\\omp"], "win32")).toEqual({
      path: "C:\\omp;C:\\a",
    });
  });

  it("defaults to Path on win32 when no PATH variant exists", () => {
    expect(prependEnvPath({}, ["C:\\omp"], "win32")).toEqual({ Path: "C:\\omp" });
    expect(prependEnvPath({ Path: "" }, ["C:\\omp"], "win32")).toEqual({ Path: "C:\\omp" });
  });

  it("merges and removes duplicate case-variants on win32", () => {
    const env: NodeJS.ProcessEnv = { Path: "C:\\a", PATH: "C:\\b", path: "C:\\c", KEEP: "1" };
    prependEnvPath(env, ["C:\\omp"], "win32");
    expect(env).toEqual({ Path: "C:\\omp;C:\\a;C:\\b;C:\\c", KEEP: "1" });
    expect("PATH" in env).toBe(false);
    expect("path" in env).toBe(false);
  });
});
