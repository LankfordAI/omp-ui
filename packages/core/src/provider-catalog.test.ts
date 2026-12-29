import { describe, expect, it } from "vitest";
import {
  OAUTH_LOGIN_RISK_NAME_SUFFIX,
  RPC_RISK_LOGIN_MIN_OMP,
  isOmpRpcLoginBlockedError,
  oauthLoginRiskFromRosterName,
  providerSunset,
  resolveOAuthProviderSpecs,
  supportsRpcRiskLogin,
  terminalLoginCommand,
  terminalLoginExplanation,
  PROVIDER_ENV_NAMES,
  PROVIDER_KEY_SPECS,
  providerEnvNamesForModel,
  providerSpecById,
  withoutProviderKeys,
  type LoginProvider,
} from "./provider-catalog";

describe("PROVIDER_KEY_SPECS", () => {
  it("gives every spec a distinct id", () => {
    const ids = PROVIDER_KEY_SPECS.map((spec) => spec.id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it("never lets two specs share an environment variable", () => {
    // PROVIDER_ENV_NAMES is primary-then-alternates across every spec, so a
    // duplicate here means one env name authenticates two rows on the page.
    const dupes = PROVIDER_ENV_NAMES.filter((name, index) => PROVIDER_ENV_NAMES.indexOf(name) !== index);
    expect(dupes).toEqual([]);
  });

  it("resolves each spec by its own id and none by an unknown one", () => {
    for (const spec of PROVIDER_KEY_SPECS) {
      expect(providerSpecById(spec.id)).toBe(spec);
    }
    expect(providerSpecById("sambanova")).toBeUndefined();
  });

  it("carries the omp v19.4.4 OpenCode Console label and the Yolo-Auto sunset (#1596)", () => {
    // Upstream renamed OpenCode Zen (provider id/env unchanged) and announced
    // the Yolo-Auto service shutdown for 2026-12-18.
    expect(providerSpecById("opencode")?.label).toBe("OpenCode Console");
    expect(providerSpecById("opencode")?.env).toBe("OPENCODE_API_KEY");
    expect(providerSpecById("yolo-auto")?.sunsetAt).toBe("2026-12-18");
    // Every other row keeps working normally: no accidental sunset.
    const sunsetting = PROVIDER_KEY_SPECS.filter((spec) => spec.sunsetAt !== undefined);
    expect(sunsetting.map((spec) => spec.id)).toEqual(["yolo-auto"]);
  });

  it("catalogues the omp v19.4.3 MiniMax CN/Code providers for env hygiene", () => {
    // Upstream docs/providers.md at v19.4.3 registers these as separate
    // providers; without rows here their keys survive withoutProviderKeys and
    // their sessions bucket as custom/other in telemetry.
    expect(providerSpecById("minimax-cn")?.env).toBe("MINIMAX_CN_API_KEY");
    expect(providerSpecById("minimax-code")?.env).toBe("MINIMAX_CODE_API_KEY");
    expect(providerSpecById("minimax-code-cn")?.env).toBe("MINIMAX_CODE_CN_API_KEY");
    const stripped = withoutProviderKeys({
      MINIMAX_API_KEY: "a",
      MINIMAX_CN_API_KEY: "b",
      MINIMAX_CODE_API_KEY: "c",
      MINIMAX_CODE_CN_API_KEY: "d",
      KEEP_ME: "e",
    });
    expect(stripped).toEqual({ KEEP_ME: "e" });
  });

  it("catalogues the omp v19.8.16 StepFun China and Step Plan providers for env hygiene", () => {
    expect(providerSpecById("stepfun")?.env).toBe("STEPFUN_API_KEY");
    expect(providerSpecById("stepfun-cn")?.env).toBe("STEPFUN_CN_API_KEY");
    expect(providerSpecById("stepfun-plan")?.env).toBe("STEPFUN_PLAN_API_KEY");
    expect(providerSpecById("stepfun-plan-cn")?.env).toBe("STEPFUN_PLAN_CN_API_KEY");
    const stripped = withoutProviderKeys({
      STEPFUN_API_KEY: "a",
      STEPFUN_CN_API_KEY: "b",
      STEPFUN_PLAN_API_KEY: "c",
      STEPFUN_PLAN_CN_API_KEY: "d",
      KEEP_ME: "e",
    });
    expect(stripped).toEqual({ KEEP_ME: "e" });
  });

  it("catalogues the omp v19.5.1 CoralBricks subscription credential", () => {
    expect(providerSpecById("coralbricks-subscription")).toEqual({
      id: "coralbricks-subscription",
      label: "CoralBricks",
      group: "models",
      env: "CORAL_SUBSCRIPTION_KEY",
      alsoRead: ["CORALBRICKS_SUBSCRIPTION_KEY"],
    });
    expect(PROVIDER_ENV_NAMES).toContain("CORAL_SUBSCRIPTION_KEY");
    expect(PROVIDER_ENV_NAMES.indexOf("CORAL_SUBSCRIPTION_KEY")).toBeLessThan(
      PROVIDER_ENV_NAMES.indexOf("CORALBRICKS_SUBSCRIPTION_KEY"),
    );
    // Metered CORAL_API_KEY is a separate upstream lane with no catalog row,
    // so it is intentionally preserved here.
    expect(
      withoutProviderKeys({
        CORAL_SUBSCRIPTION_KEY: "a",
        CORALBRICKS_SUBSCRIPTION_KEY: "b",
        CORAL_API_KEY: "meter",
        KEEP_ME: "c",
      }),
    ).toEqual({ CORAL_API_KEY: "meter", KEEP_ME: "c" });
    const names = providerEnvNamesForModel("coralbricks-subscription/deepseek-v4.1-flash-value");
    expect(names).toContain("CORAL_SUBSCRIPTION_KEY");
    expect(names).toContain("CORALBRICKS_SUBSCRIPTION_KEY");
  });
});

describe("providerSunset", () => {
  it("says nothing for providers without an announced shutdown", () => {
    expect(providerSunset(null, new Date("2026-12-04T12:00:00Z"))).toBeNull();
  });

  it("warns ahead of the sunset day but leaves the row usable", () => {
    const before = providerSunset("2026-12-18", new Date("2026-12-17T23:59:59Z"));
    expect(before).not.toBeNull();
    expect(before!.ended).toBe(false);
    expect(before!.text).toContain("2026-12-18");
  });

  it("marks the service ended from the sunset day (UTC) on", () => {
    const at = providerSunset("2026-12-18", new Date("2026-12-18T00:00:00Z"));
    expect(at).toEqual({
      ended: true,
      text: "Service ended 2026-12-18; a key here can no longer authenticate.",
    });
  });

  it("treats an unparseable sunset date as no sunset", () => {
    expect(providerSunset("sometime next year", new Date())).toBeNull();
  });
});

const roster = (id: string, name: string): LoginProvider => ({
  id,
  name,
  available: true,
  authenticated: false,
});

describe("Google AI Ultra sign-in (issue #1669)", () => {
  it("places the curated Ultra row first and keeps omp's Gemini API-key row behind it", () => {
    // Names exactly as omp v19.4.10 get_login_providers reports them: the
    // Ultra row leads the roster, `google` is its Gemini API-key sibling.
    const rows = resolveOAuthProviderSpecs([
      roster("google-ai-ultra", "Sign in with Google (AI Ultra)"),
      roster("google", "Gemini API key"),
      roster("openai-codex", "ChatGPT Plus/Pro (Codex Subscription)"),
    ]);
    expect(rows[0]).toEqual({
      id: "google-ai-ultra",
      providerId: "google-ai-ultra",
      label: "Google AI Ultra",
      hint: "AI Ultra plan — models appear as google-ai-ultra/…",
    });
    // Curated rows keep table order (Ultra leads, matching omp's /login),
    // then the dynamic rows in roster order; Ultra stays ahead of `google`.
    expect(rows.map((row) => row.providerId)).toEqual(["google-ai-ultra", "openai-codex", "google"]);
    // The Gemini API-key login rides the dynamic fallback with omp's own name.
    const gemini = rows.find((row) => row.providerId === "google");
    expect(gemini?.label).toBe("Gemini API key");
    expect(gemini?.hint).toBe("google");
  });

  it("drops the Ultra row for a binary whose roster has none", () => {
    // Pre-19.4.10 rosters: no google-ai-ultra entry, no fallback row invented.
    const rows = resolveOAuthProviderSpecs([roster("openai-codex", "ChatGPT Plus/Pro")]);
    expect(rows.map((row) => row.providerId)).toEqual(["openai-codex"]);
  });

  it("drops the Ultra row when omp marks it unavailable", () => {
    const rows = resolveOAuthProviderSpecs([
      { id: "google-ai-ultra", name: "Sign in with Google (AI Ultra)", available: false, authenticated: false },
      roster("openai-codex", "ChatGPT Plus/Pro"),
    ]);
    expect(rows.map((row) => row.providerId)).toEqual(["openai-codex"]);
  });

  it("flags the curated Ultra row if a future roster marks it with the risk suffix", () => {
    // 19.4.10 lists it unmarked; the curated entry still honors the marker.
    const rows = resolveOAuthProviderSpecs([
      roster("google-ai-ultra", `Sign in with Google (AI Ultra)${OAUTH_LOGIN_RISK_NAME_SUFFIX}`),
    ]);
    expect(rows[0]?.riskWarningLogin).toBe(true);
    expect(rows[0]?.label).toBe("Google AI Ultra");
  });
});

describe("Stencil curated OAuth row (issue #1821)", () => {
  it("places Stencil (omp pass) first ahead of Ultra and Codex when present", () => {
    const rows = resolveOAuthProviderSpecs([
      roster("openai-codex", "ChatGPT Plus/Pro"),
      roster("google-ai-ultra", "Sign in with Google (AI Ultra)"),
      roster("stencil", "Stencil (omp pass)"),
      roster("google", "Gemini API key"),
    ]);
    expect(rows.map((r) => r.providerId)).toEqual([
      "stencil",
      "google-ai-ultra",
      "openai-codex",
      "google",
    ]);
    expect(rows[0]).toEqual({
      id: "stencil",
      providerId: "stencil",
      label: "Stencil (omp pass)",
      hint: "omp pass — models appear as stencil/…",
    });
  });

  it("omits Stencil when absent or unavailable in the roster", () => {
    const rows = resolveOAuthProviderSpecs([
      { id: "stencil", name: "Stencil", available: false, authenticated: false },
      roster("openai-codex", "ChatGPT Plus/Pro"),
    ]);
    expect(rows.map((r) => r.providerId)).toEqual(["openai-codex"]);
  });

  it("preserves risk-warning stripping on the curated Stencil row", () => {
    const rows = resolveOAuthProviderSpecs([
      roster("stencil", `Stencil${OAUTH_LOGIN_RISK_NAME_SUFFIX}`),
    ]);
    expect(rows[0]?.riskWarningLogin).toBe(true);
    expect(rows[0]?.label).toBe("Stencil (omp pass)");
  });
});

describe("SubQ provider (issue #1839)", () => {
  it("catalogs the SUBQ_API_KEY credential row", () => {
    expect(providerSpecById("subq")).toEqual({
      id: "subq",
      label: "SubQ",
      group: "models",
      env: "SUBQ_API_KEY",
      hint: "console.subq.ai",
    });
    expect(PROVIDER_ENV_NAMES).toContain("SUBQ_API_KEY");
  });

  it("redacts SUBQ_API_KEY from inherited environments", () => {
    expect(withoutProviderKeys({ SUBQ_API_KEY: "x", KEEP_ME: "y" })).toEqual({ KEEP_ME: "y" });
  });

  it("forwards SUBQ_API_KEY for subq models", () => {
    expect(providerEnvNamesForModel("subq/subq-snap-1.3")).toContain("SUBQ_API_KEY");
  });

  it("resolves the curated SubQ sign-in row after Codex, ahead of uncurated rows", () => {
    const rows = resolveOAuthProviderSpecs([
      roster("subq", "SubQ"),
      roster("openai-codex", "ChatGPT Plus/Pro"),
      roster("google", "Gemini API key"),
    ]);
    expect(rows.map((row) => row.providerId)).toEqual(["openai-codex", "subq", "google"]);
    expect(rows[1]).toEqual({
      id: "subq",
      providerId: "subq",
      label: "SubQ",
      hint: "SubQ API key — models appear as subq/…",
    });
  });

  it("omits the SubQ sign-in row when absent or unavailable in the roster", () => {
    expect(
      resolveOAuthProviderSpecs([roster("openai-codex", "ChatGPT Plus/Pro")]).map(
        (row) => row.providerId,
      ),
    ).toEqual(["openai-codex"]);
    expect(
      resolveOAuthProviderSpecs([
        { id: "subq", name: "SubQ", available: false, authenticated: false },
        roster("openai-codex", "ChatGPT Plus/Pro"),
      ]).map((row) => row.providerId),
    ).toEqual(["openai-codex"]);
  });

  it("flags the curated SubQ row if a future roster marks it with the risk suffix", () => {
    const rows = resolveOAuthProviderSpecs([
      roster("subq", `SubQ${OAUTH_LOGIN_RISK_NAME_SUFFIX}`),
    ]);
    expect(rows[0]?.riskWarningLogin).toBe(true);
    expect(rows[0]?.label).toBe("SubQ");
  });
});

describe("login-risk providers (issue #1197)", () => {
  it("flags a discovered roster entry whose name carries omp's risk suffix", () => {
    // Names exactly as omp v18.18.7+ getOAuthProviders() reports them.
    const rows = resolveOAuthProviderSpecs([
      roster("google-antigravity", `Google Antigravity${OAUTH_LOGIN_RISK_NAME_SUFFIX}`),
      roster("anthropic", "Anthropic"),
    ]);
    const agy = rows.find((row) => row.providerId === "google-antigravity");
    expect(agy?.riskWarningLogin).toBe(true);
    // The suffix is omp's warning marker, not part of the product name.
    expect(agy?.label).toBe("Google Antigravity");
    expect(rows.find((row) => row.providerId === "anthropic")?.riskWarningLogin).toBeUndefined();
  });

  it("flags a curated spec whose roster entry carries the suffix", () => {
    const rows = resolveOAuthProviderSpecs([
      roster("openai-codex", `ChatGPT Plus/Pro${OAUTH_LOGIN_RISK_NAME_SUFFIX}`),
    ]);
    expect(rows[0]?.riskWarningLogin).toBe(true);
  });

  it("leaves an unmarked entry without the flag", () => {
    const rows = resolveOAuthProviderSpecs([roster("openai-codex", "ChatGPT Plus/Pro")]);
    expect(rows[0]).not.toHaveProperty("riskWarningLogin");
  });

  it("gates RPC risk-prompt answering at omp 18.22.1 (upstream #19527)", () => {
    // The pin's floor: 18.22.0 rejects the pre-auth prompt, 18.22.1 emits it
    // as an input frame (verified against both tags and live on 18.22.2).
    expect(supportsRpcRiskLogin("18.22.0")).toBe(false);
    expect(supportsRpcRiskLogin(RPC_RISK_LOGIN_MIN_OMP)).toBe(true);
    expect(supportsRpcRiskLogin("18.22.2")).toBe(true);
    expect(supportsRpcRiskLogin("19.0.0")).toBe(true);
    // Unknown sorts to the terminal path: an older binary rejects the prompt.
    expect(supportsRpcRiskLogin(null)).toBe(false);
    expect(supportsRpcRiskLogin("nightly")).toBe(false);
  });

  it("detects the risk marker only at the name's end", () => {
    expect(oauthLoginRiskFromRosterName(`X${OAUTH_LOGIN_RISK_NAME_SUFFIX}`)).toBe(true);
    expect(oauthLoginRiskFromRosterName(`X${OAUTH_LOGIN_RISK_NAME_SUFFIX} extra`)).toBe(false);
    expect(oauthLoginRiskFromRosterName("X (at your own risk!)")).toBe(false);
  });

  it("names the real terminal command", () => {
    // Verified against upstream commands/login.ts: `omp login <provider>`.
    expect(terminalLoginCommand("google-antigravity")).toBe("omp login google-antigravity");
    expect(terminalLoginExplanation("antigravity-cli")).toContain("omp login antigravity-cli");
  });

  it("maps omp's RPC login refusal to the terminal explanation", () => {
    // Both rpc-mode.ts refusals (pre-auth prompt, secret input) end on this tail.
    expect(
      isOmpRpcLoginBlockedError(
        "Provider 'google-antigravity' requires interactive prompts which are not supported in RPC mode. Use the terminal UI to log in.",
      ),
    ).toBe(true);
    expect(
      isOmpRpcLoginBlockedError(
        "Provider 'x' requires secret input, which is not supported in RPC mode. Use the terminal UI to log in.",
      ),
    ).toBe(true);
    expect(isOmpRpcLoginBlockedError("Unknown OAuth provider: nope")).toBe(false);
    expect(isOmpRpcLoginBlockedError("sign-in failed")).toBe(false);
  });
});

describe("providerEnvNamesForModel", () => {
  const searchEnvs = PROVIDER_KEY_SPECS.filter((s) => s.group === "search").flatMap((s) => [
    s.env,
    ...(s.alsoRead ?? []),
  ]);

  it("returns forwardable primary + alternate API key env names for a provider/model selector plus search envs, excluding OAuth tokens", () => {
    const names = providerEnvNamesForModel("anthropic/claude-sonnet-4-5");
    expect(names).toContain("ANTHROPIC_API_KEY");
    expect(names).not.toContain("ANTHROPIC_OAUTH_TOKEN");
    expect(names).toContain("ANTHROPIC_AUTH_TOKEN");
    for (const env of searchEnvs) {
      expect(names).toContain(env);
    }
    expect(names).not.toContain("OPENAI_API_KEY");
  });

  it("matches case-insensitively and handles bare provider ids", () => {
    const names = providerEnvNamesForModel("  OpenRouter/anthropic/claude-opus-4 ");
    expect(names).toContain("OPENROUTER_API_KEY");
    expect(providerEnvNamesForModel("openai")).toContain("OPENAI_API_KEY");
  });

  it("returns only search-group env names for null or unknown provider selectors", () => {
    expect(providerEnvNamesForModel(null)).toEqual(searchEnvs);
    expect(providerEnvNamesForModel("unknown-provider/foo")).toEqual(searchEnvs);
  });
});
