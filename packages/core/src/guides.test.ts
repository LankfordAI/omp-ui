import { describe, expect, it } from "vitest";
import {
  BROWSER_PANE_GUIDE_URI,
  DISPATCH_GUIDE_URI,
  GUIDE_RESOURCE_PREFIX,
  GUIDE_SLUGS,
  GUIDE_URI_PREFIX,
  VAULT_GUIDE_URI,
  parseGuideResourcePath,
} from "./guides";

describe("guides", () => {
  it("exports canonical guide URIs for every slug", () => {
    expect(GUIDE_SLUGS).toEqual(["dispatch", "vault", "browser-pane"]);
    expect(DISPATCH_GUIDE_URI).toBe(`${GUIDE_URI_PREFIX}dispatch`);
    expect(VAULT_GUIDE_URI).toBe(`${GUIDE_URI_PREFIX}vault`);
    expect(BROWSER_PANE_GUIDE_URI).toBe(`${GUIDE_URI_PREFIX}browser-pane`);
    expect(GUIDE_RESOURCE_PREFIX).toBe("guide/");
  });

  it("parses known guide slugs", () => {
    expect(parseGuideResourcePath("guide/dispatch")).toEqual({ slug: "dispatch", known: "dispatch" });
    expect(parseGuideResourcePath("guide/vault")).toEqual({ slug: "vault", known: "vault" });
    expect(parseGuideResourcePath("guide/browser-pane")).toEqual({
      slug: "browser-pane",
      known: "browser-pane",
    });
  });

  it("classifies bare, empty, trailing-slash, nested, and unknown guide paths as unknown", () => {
    expect(parseGuideResourcePath("guide")).toEqual({ slug: "", known: null });
    expect(parseGuideResourcePath("guide/")).toEqual({ slug: "", known: null });
    expect(parseGuideResourcePath("guide/unknown")).toEqual({ slug: "unknown", known: null });
    expect(parseGuideResourcePath("guide/dispatch/")).toEqual({ slug: "dispatch/", known: null });
    expect(parseGuideResourcePath("guide/dispatch/extra")).toEqual({
      slug: "dispatch/extra",
      known: null,
    });
  });

  it("returns null for paths outside the guide namespace", () => {
    expect(parseGuideResourcePath("plan")).toBeNull();
    expect(parseGuideResourcePath("sessions")).toBeNull();
    expect(parseGuideResourcePath("openui/spec")).toBeNull();
    expect(parseGuideResourcePath("guides/dispatch")).toBeNull();
  });
});
