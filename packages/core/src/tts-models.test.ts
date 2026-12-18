import { describe, expect, it } from "vitest";
import { parseTtsModelCatalog, readTtsModels } from "./tts-models";
import type { OmpConfigRunner } from "./omp-settings";

const CATALOG = {
  models: [
    {
      provider: "xiaomi",
      kind: "tts",
      id: "mimo-v2.5-tts",
      selector: "xiaomi/mimo-v2.5-tts",
      name: "MiMo v2.5 TTS",
      thinking: null,
    },
    {
      provider: "openai",
      kind: "tts",
      id: "gpt-4o-mini-tts:hd",
      selector: "openai/gpt-4o-mini-tts:hd",
      name: "GPT-4o Mini TTS HD",
      thinking: null,
    },
    {
      provider: "local",
      kind: "tts",
      id: "phonon-v1",
      selector: "local/phonon-v1",
      name: "Phonon Local",
      thinking: null,
    },
  ],
};

describe("parseTtsModelCatalog", () => {
  it("keeps catalog order, every provider, and opaque colon-suffix selectors", () => {
    expect(parseTtsModelCatalog(CATALOG)).toEqual([
      { selector: "xiaomi/mimo-v2.5-tts", name: "MiMo v2.5 TTS" },
      { selector: "openai/gpt-4o-mini-tts:hd", name: "GPT-4o Mini TTS HD" },
      { selector: "local/phonon-v1", name: "Phonon Local" },
    ]);
  });

  it("drops non-tts rows and rows without a usable selector", () => {
    const models = parseTtsModelCatalog({
      models: [
        { provider: "openrouter", kind: "judge", selector: "openrouter/typesafe/jev-1.13", name: "Jev" },
        { provider: "xiaomi", kind: "tts", name: "No Selector" },
        { provider: "xiaomi", kind: "tts", selector: "", name: "Empty" },
        { provider: "xiaomi", kind: "tts", selector: 42 },
        "garbage",
        null,
        { provider: "xiaomi", kind: "tts", selector: "xiaomi/mimo-v2.5-tts" },
      ],
    });
    expect(models).toEqual([{ selector: "xiaomi/mimo-v2.5-tts", name: "xiaomi/mimo-v2.5-tts" }]);
  });

  it("collapses duplicate selectors to the first row", () => {
    const models = parseTtsModelCatalog({
      models: [
        { provider: "xiaomi", kind: "tts", selector: "xiaomi/mimo-v2.5-tts", name: "MiMo" },
        { kind: "tts", selector: "xiaomi/mimo-v2.5-tts", name: "MiMo again" },
      ],
    });
    expect(models).toEqual([{ selector: "xiaomi/mimo-v2.5-tts", name: "MiMo" }]);
  });

  it("rejects unparseable shapes", () => {
    expect(parseTtsModelCatalog(null)).toBeNull();
    expect(parseTtsModelCatalog({})).toBeNull();
    expect(parseTtsModelCatalog({ models: "nope" })).toBeNull();
    expect(parseTtsModelCatalog([])).toBeNull();
  });
});

describe("readTtsModels", () => {
  it("reports a missing binary without throwing", async () => {
    await expect(readTtsModels({ ompPath: null })).resolves.toEqual({
      models: [],
      discovered: false,
      error: "omp binary not found",
    });
  });

  it("probes the tts kind under the live environment", async () => {
    const run: OmpConfigRunner = async (args) => {
      expect(args).toEqual(["models", "--kind", "tts", "--json"]);
      return JSON.stringify(CATALOG);
    };
    const snapshot = await readTtsModels({ ompPath: "/bin/omp" }, run);
    expect(snapshot.discovered).toBe(true);
    expect(snapshot.error).toBeNull();
    expect(snapshot.models.map((m) => m.selector)).toEqual([
      "xiaomi/mimo-v2.5-tts",
      "openai/gpt-4o-mini-tts:hd",
      "local/phonon-v1",
    ]);
  });

  it("degrades to discovered:false on bad JSON and on probe failure", async () => {
    const bad: OmpConfigRunner = async () => "not json";
    await expect(readTtsModels({ ompPath: "/bin/omp" }, bad)).resolves.toEqual({
      models: [],
      discovered: false,
      error: "omp did not return a model list",
    });
    const failing: OmpConfigRunner = async () => {
      throw new Error("  omp: command models not found for kind tts  ");
    };
    const snapshot = await readTtsModels({ ompPath: "/bin/omp" }, failing);
    expect(snapshot.models).toEqual([]);
    expect(snapshot.discovered).toBe(false);
    expect(snapshot.error).toBe("omp: command models not found for kind tts");
  });
});
