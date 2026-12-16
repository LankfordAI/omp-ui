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
  expect(catalog.resolve(advertised.id)?.credential).toBe("synthetic-secret");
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
