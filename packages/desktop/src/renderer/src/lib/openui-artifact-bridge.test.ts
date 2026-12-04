import { describe, expect, it } from "vitest";
import {
  artifactStateToOpenUiInitialState,
  buildOpenUiDatasetToolProvider,
  diffOpenUiStateToArtifactPatch,
} from "./openui-artifact-bridge";

describe("openui-artifact-bridge", () => {
  it("maps ArtifactDataSnapshot.userState to $-prefixed OpenUI initialState", () => {
    expect(artifactStateToOpenUiInitialState({})).toBeUndefined();
    expect(artifactStateToOpenUiInitialState({ filter: "open", page: 2 })).toEqual({
      $filter: "open",
      $page: 2,
    });
  });

  it("diffs OpenUI reactive $state updates into minimal CAS set/remove patches", () => {
    const noChange = diffOpenUiStateToArtifactPatch({ $filter: "open", nonState: 1 }, { filter: "open" });
    expect(noChange).toBeNull();

    const changed = diffOpenUiStateToArtifactPatch(
      { $filter: "closed", $sort: "asc" },
      { filter: "open", staleKey: true },
    );
    expect(changed).toEqual({
      set: { filter: "closed", sort: "asc" },
      remove: ["staleKey"],
      nextPersisted: { filter: "closed", sort: "asc" },
    });
  });

  it("builds a read-only local toolProvider exposing only declared snapshot datasets", async () => {
    expect(buildOpenUiDatasetToolProvider({})).toBeNull();
    const provider = buildOpenUiDatasetToolProvider({
      metrics: [{ id: 1, value: 42 }],
      summary: { total: 1 },
    });
    expect(provider).not.toBeNull();
    expect(Object.keys(provider!)).toEqual(["metrics", "summary"]);
    expect(await provider!.metrics!({})).toEqual([{ id: 1, value: 42 }]);
    expect(await provider!.summary!({})).toEqual({ total: 1 });
  });
});
