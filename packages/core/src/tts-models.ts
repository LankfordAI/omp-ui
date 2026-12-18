import * as os from "node:os";
import { execOmpConfigRunner, type OmpConfigRunner } from "./omp-settings";
import type { TtsModelOption, TtsModelSnapshot } from "./types";

/**
 * Parse of `omp models --kind tts --json` → speech-role options, in catalog
 * order (issue #1816). Unparseable shapes yield null; rows are dropped unless
 * kind is "tts" and selector is a non-empty string; duplicate selectors
 * collapse to the first. Like the judge parser, `local` rows stay: omp itself
 * calls the speech APIs, so anything it lists is usable. A selector is OPAQUE
 * here and everywhere downstream — never run it through parseModelRole; a
 * trailing `:word` is part of the model id, not a thinking level.
 */
export function parseTtsModelCatalog(json: unknown): TtsModelOption[] | null {
  const models = (json as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return null;
  const options: TtsModelOption[] = [];
  const seen = new Set<string>();
  for (const raw of models) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    if (row["kind"] !== "tts") continue;
    const selector = row["selector"];
    if (typeof selector !== "string" || selector === "") continue;
    if (seen.has(selector)) continue;
    seen.add(selector);
    const name = typeof row["name"] === "string" && row["name"] !== "" ? row["name"] : selector;
    options.push({ selector, name });
  }
  return options;
}

/**
 * The installed omp's TTS catalog. Runs under the LIVE process.env exactly
 * like readJudgeModels (the listing can be key-gated, and the user's global
 * config defines further speech models). Never throws; a failed or unparseable
 * probe yields `discovered: false` with a short reason.
 */
export async function readTtsModels(
  { ompPath, env = process.env }: { ompPath: string | null; env?: NodeJS.ProcessEnv },
  run: OmpConfigRunner = execOmpConfigRunner(ompPath ?? ""),
): Promise<TtsModelSnapshot> {
  if (ompPath === null) {
    return { models: [], discovered: false, error: "omp binary not found" };
  }
  try {
    const stdout = await run(["models", "--kind", "tts", "--json"], {
      cwd: os.tmpdir(),
      env,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return { models: [], discovered: false, error: "omp did not return a model list" };
    }
    const models = parseTtsModelCatalog(parsed);
    return models === null
      ? { models: [], discovered: false, error: "omp did not return a model list" }
      : { models, discovered: true, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { models: [], discovered: false, error: message.trim() || "omp model probe failed" };
  }
}
