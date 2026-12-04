import { describe, expect, it } from "vitest";
import {
  BTW_INJECT_MIN_OMP,
  BTW_NATIVE_INJECT_MIN_OMP,
  supportsBtwInject,
  supportsNativeBtwInject,
} from "./btw-inject";

describe("btw-inject version gates", () => {
  it("gates the <inject> affordance at 18.16.0 and hides it for unknown versions", () => {
    expect(BTW_INJECT_MIN_OMP).toBe("18.16.0");
    expect(supportsBtwInject(null)).toBe(false);
    expect(supportsBtwInject("18.15.9")).toBe(false);
    expect(supportsBtwInject("18.16.0")).toBe(true);
    expect(supportsBtwInject("19.4.3")).toBe(true);
  });

  it("gates the native btw inject option and btw_record.inject field at 19.4.3 (issue #1578)", () => {
    expect(BTW_NATIVE_INJECT_MIN_OMP).toBe("19.4.3");
    expect(supportsNativeBtwInject(null)).toBe(false);
    expect(supportsNativeBtwInject("19.2.1")).toBe(false);
    expect(supportsNativeBtwInject("19.4.2")).toBe(false);
    expect(supportsNativeBtwInject("19.4.3")).toBe(true);
    expect(supportsNativeBtwInject("19.5.0")).toBe(true);
  });
});
