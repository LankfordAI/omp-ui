import { describe, expect, it } from "vitest";
import {
  isLocalUri,
  isValidLocalRelativeName,
  LOCAL_URI_PREFIX,
  localUriForValue,
  localValueFromUri,
  MAX_LOCAL_RELATIVE_LENGTH,
} from "./local-uri";

describe("local URI validation", () => {
  it("accepts nested relative names and rejects malformed segments", () => {
    expect(isValidLocalRelativeName("hero.png")).toBe(true);
    expect(isValidLocalRelativeName("assets/images/hero.png")).toBe(true);
    expect(isValidLocalRelativeName("assets/a:b/file name.txt")).toBe(true);

    expect(isValidLocalRelativeName("")).toBe(false);
    expect(isValidLocalRelativeName("/etc/passwd")).toBe(false);
    expect(isValidLocalRelativeName("C:secret.txt")).toBe(false);
    expect(isValidLocalRelativeName("assets\\hero.png")).toBe(false);
    expect(isValidLocalRelativeName("a\u0000b.png")).toBe(false);
    expect(isValidLocalRelativeName("hero.png?raw=1")).toBe(false);
    expect(isValidLocalRelativeName("hero.png#L2")).toBe(false);
    expect(isValidLocalRelativeName("assets//hero.png")).toBe(false);
    expect(isValidLocalRelativeName("./hero.png")).toBe(false);
    expect(isValidLocalRelativeName("assets/../hero.png")).toBe(false);
    expect(isValidLocalRelativeName("assets/hero.png/")).toBe(false);
  });

  it("enforces the maximum relative-name length", () => {
    expect(MAX_LOCAL_RELATIVE_LENGTH).toBe(4096);
    expect(isValidLocalRelativeName(`a/${"x".repeat(4094)}`)).toBe(true);
    expect(isValidLocalRelativeName(`a/${"x".repeat(4095)}`)).toBe(false);
  });

  it("canonicalizes validated values and extracts them from canonical URIs", () => {
    expect(LOCAL_URI_PREFIX).toBe("local://");
    expect(localUriForValue("assets/hero.png")).toBe("local://assets/hero.png");
    expect(localValueFromUri("local://assets/hero.png")).toBe("assets/hero.png");
    expect(isLocalUri("local://assets/hero.png")).toBe(true);
    expect(() => localUriForValue("../hero.png")).toThrow(/local/i);
  });

  it("returns null for non-local or non-canonical URIs", () => {
    for (const uri of [
      "file:///tmp/a.png",
      "https://example.test/a.png",
      "LOCAL://assets/hero.png",
      "local:///assets/hero.png",
      "local://assets/hero.png#L1",
      "local://assets/hero.png?raw=1",
      "local://assets/../hero.png",
      "local://C:hero.png",
      "local://",
      "out://artifact.html",
    ]) {
      expect(localValueFromUri(uri), uri).toBeNull();
      expect(isLocalUri(uri), uri).toBe(false);
    }
  });
});
