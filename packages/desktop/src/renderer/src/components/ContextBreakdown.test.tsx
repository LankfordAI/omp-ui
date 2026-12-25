// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { ContextBreakdownView } from "@omp-ui/core/context-breakdown";
import { ContextBreakdownCluster } from "./ContextBreakdown";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const BASE: ContextBreakdownView = {
  available: true,
  categories: [{ id: "messages", label: "Messages", tokens: 40_000 }],
  usedTokens: 40_000,
  freeTokens: 160_000,
  autoCompactBufferTokens: 13_500,
  contextWindow: 200_000,
  thresholdTokens: 186_500,
  snapcompactSavedTokens: null,
  fetchedAtMs: 0,
};

let root: Root | null = null;

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

function render(breakdown: ContextBreakdownView): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<ContextBreakdownCluster breakdown={breakdown} />));
}

describe("ContextBreakdownCluster server occupancy", () => {
  it("labels an explicit server anchor separately from the local categories", () => {
    render({ ...BASE, occupancySource: "server", serverMeasuredTokens: 82_000 });
    expect(document.body.textContent).toContain("Server-reported at last reply");
    expect(document.body.textContent).toContain("82K");
    expect(document.body.textContent).not.toContain("Local estimate");
  });

  it("labels an explicit local estimate and omits labels when the source is absent", () => {
    render({ ...BASE, occupancySource: "estimate" });
    expect(document.body.textContent).toContain("Local estimate");
    act(() => root!.render(<ContextBreakdownCluster breakdown={BASE} />));
    expect(document.body.textContent).not.toContain("Server-reported at last reply");
    expect(document.body.textContent).not.toContain("Local estimate");
  });
});
