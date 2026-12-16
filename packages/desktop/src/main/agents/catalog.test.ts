import { expect, it } from "vitest";
import { ModelCatalog } from "./catalog";

const entry = { model: "inert", endpoint: "http://127.0.0.1:9000/v1/chat/completions", account: "test",
  credentialRef: "OMP_UI_AGENT_KEY_TEST" };

it("pins each account, endpoint and price to a selection without exposing provider secrets", () => {
  const env = { OMP_UI_AGENT_MODELS: JSON.stringify([entry]), OMP_UI_AGENT_KEY_TEST: "synthetic-secret" };
  const catalog = new ModelCatalog(env);
  const [advertised] = catalog.available();
  expect(advertised).toMatchObject({ account: "test", model: "inert", inputMicroUsdPerMillion: null });
  expect(JSON.stringify(advertised)).not.toMatch(/synthetic-secret|OMP_UI_AGENT_KEY|127\.0\.0\.1/);
  const resolved = catalog.resolve(advertised.id);
  expect(resolved?.kind).toBe("broker");
  expect(resolved?.kind === "broker" ? resolved.credential : null).toBe("synthetic-secret");
  for (const change of [{ model: "other" }, { endpoint: "https://example.invalid/v1/chat/completions" },
    { account: "another" }, { inputMicroUsdPerMillion: 500 }]) {
    const next = new ModelCatalog({ ...env, OMP_UI_AGENT_MODELS: JSON.stringify([{ ...entry, ...change }]) });
    expect(next.resolve(advertised.id)).toBeNull();
  }
  env.OMP_UI_AGENT_KEY_TEST = "";
  expect(catalog.resolve(advertised.id)).toBeNull();
  expect(catalog.available()).toEqual([]);
});

it("never falls back to shell or ordinary provider variables", () => {
  expect(new ModelCatalog({ OPENAI_API_KEY: "not-granted" }).available()).toEqual([]);
  for (const change of [{ credentialRef: "OPENAI_API_KEY" }, { credential: "plaintext" },
    { endpoint: "http://example.invalid/v1/chat/completions" }, { model: "*" }, { maxTokens: -1 }]) {
    expect(() => new ModelCatalog({ OMP_UI_AGENT_MODELS: JSON.stringify([{ ...entry, ...change }]) })).toThrow(/configuration/);
  }
});

it("merges omp chat models with broker models, scopes availableForPage, and validates thinking levels", async () => {
  const env = { OMP_UI_AGENT_MODELS: JSON.stringify([entry]), OMP_UI_AGENT_KEY_TEST: "synthetic-secret" };
  const catalog = new ModelCatalog(env, undefined, {
    readChatModels: async () => ({
      discovered: true,
      error: null,
      models: [
        {
          provider: "anthropic",
          id: "claude-fable-5",
          name: "Claude Fable 5",
          contextWindow: 200_000,
          maxTokens: 64_000,
          reasoning: true,
          thinking: { efforts: ["low", "medium", "high"] },
          cost: { input: 3, output: 15 },
          input: ["text", "image"],
        },
        {
          provider: "local",
          id: "plain-chat",
          name: "Plain Chat",
          maxTokens: 2048,
          reasoning: false,
        },
      ],
    }),
    providerEnv: () => ({ ANTHROPIC_API_KEY: "test-key" }),
  });

  expect(await catalog.refreshOmp()).toBe(true);
  expect(await catalog.refreshOmp()).toBe(false);
  expect(catalog.ompCount()).toBe(2);

  const brokerModel = catalog.availableForPage([])[0]!;
  expect(brokerModel.source).toBe("broker");
  expect(catalog.availableForPage([])).toHaveLength(1);
  expect(catalog.availableForPage(["anthropic/claude-fable-5"])).toHaveLength(2);

  const ompModel = catalog.available().find((m) => m.id === "anthropic/claude-fable-5")!;
  expect(ompModel).toMatchObject({
    source: "omp",
    account: "anthropic",
    model: "claude-fable-5",
    name: "Claude Fable 5",
    maxTokens: 16384,
    inputMicroUsdPerMillion: 3_000_000,
    outputMicroUsdPerMillion: 15_000_000,
    thinkingEfforts: ["low", "medium", "high"],
  });

  expect(catalog.validateSelection(null, null)).toBeNull();
  expect(catalog.validateSelection(null, "high")).toMatch(/Choose a model/);
  expect(catalog.validateSelection("anthropic/claude-fable-5", null)).toBeNull();
  expect(catalog.validateSelection("anthropic/claude-fable-5", "auto")).toBeNull();
  expect(catalog.validateSelection("anthropic/claude-fable-5", "high")).toBeNull();
  expect(catalog.validateSelection("anthropic/claude-fable-5", "max")).toMatch(/not supported/);
  expect(catalog.validateSelection("local/plain-chat", "auto")).toMatch(/not supported/);
  expect(catalog.validateSelection("local/plain-chat", null)).toBeNull();
  expect(catalog.validateSelection(brokerModel.id, "low")).toMatch(/broker/);
  expect(catalog.validateSelection("missing/model", null)).toMatch(/unavailable/);
});
