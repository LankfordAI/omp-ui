import { describe, expect, it, vi } from "vitest";
import { configureLinuxVideoDecode, LINUX_VAAPI_FEATURES, type CommandLineLike } from "./linux-gpu-flags";

function fakeCommandLine(initialFeatures = "") {
  const switches = new Map<string, string>();
  if (initialFeatures !== "") switches.set("enable-features", initialFeatures);
  const appendSwitch = vi.fn((name: string, value?: string) => {
    switches.set(name, value ?? "");
  });
  const commandLine: CommandLineLike = {
    getSwitchValue: (name: string) => switches.get(name) ?? "",
    appendSwitch,
  };
  return {
    commandLine,
    appendSwitch,
    switches,
  };
}

describe("configureLinuxVideoDecode", () => {
  it("appends VA-API features on Linux when enable-features is empty", () => {
    const { commandLine, appendSwitch, switches } = fakeCommandLine();
    expect(configureLinuxVideoDecode(commandLine, {}, "linux")).toBe(true);
    expect(appendSwitch).toHaveBeenCalledTimes(1);
    expect(switches.get("enable-features")).toBe(LINUX_VAAPI_FEATURES.join(","));
    expect(switches.get("enable-features")).not.toContain("VaapiIgnoreDriverChecks");
  });

  it("merges non-destructively with existing enable-features and deduplicates", () => {
    const { commandLine, switches } = fakeCommandLine(
      "UseOzonePlatform, , AcceleratedVideoDecodeLinuxGL, WaylandWindowDecorations, UseOzonePlatform",
    );
    expect(configureLinuxVideoDecode(commandLine, {}, "linux")).toBe(true);
    expect(switches.get("enable-features")).toBe(
      "UseOzonePlatform,AcceleratedVideoDecodeLinuxGL,WaylandWindowDecorations,AcceleratedVideoDecodeLinuxZeroCopyGL",
    );
  });

  it("is a no-op off Linux", () => {
    for (const platform of ["darwin", "win32"] as const) {
      const { commandLine, appendSwitch } = fakeCommandLine("ExistingFeature");
      expect(configureLinuxVideoDecode(commandLine, {}, platform)).toBe(false);
      expect(appendSwitch).not.toHaveBeenCalled();
    }
  });

  it("is a no-op in headless verification runs (OMP_UI_HEADLESS=1)", () => {
    const { commandLine, appendSwitch } = fakeCommandLine();
    expect(configureLinuxVideoDecode(commandLine, { OMP_UI_HEADLESS: "1" }, "linux")).toBe(false);
    expect(appendSwitch).not.toHaveBeenCalled();
  });

  it("is a no-op when opted out via OMP_UI_DISABLE_VAAPI=1", () => {
    const { commandLine, appendSwitch } = fakeCommandLine();
    expect(configureLinuxVideoDecode(commandLine, { OMP_UI_DISABLE_VAAPI: "1" }, "linux")).toBe(false);
    expect(appendSwitch).not.toHaveBeenCalled();
  });
});
