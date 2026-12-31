import * as os from "node:os";
import { execOmpConfigRunner, type OmpConfigRunner } from "./omp-settings";
import type { MediaCatalogOption, MediaCatalogSnapshot } from "./types";

const ACCEPTED_KINDS: Readonly<Record<string, true>> = {
  image: true,
  tts: true,
  stt: true,
  video: true,
  audio: true,
  "3d": true,
};

/**
 * Parse `omp models stencil --kind all --json` → hosted media model options.
 * Accepts only `provider === "stencil"`, nonempty `fal/` IDs, and exact
 * `stencil/fal/...` selectors. Preserves nested IDs verbatim, deduplicates by
 * selector in order, uses ID as missing name, never parses thinking suffixes.
 */
export function parseMediaCatalog(json: unknown): MediaCatalogOption[] | null {
  const models = (json as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return null;
  const options: MediaCatalogOption[] = [];
  const seen = new Set<string>();
  for (const raw of models) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    if (row["provider"] !== "stencil") continue;
    const id = row["id"];
    if (typeof id !== "string" || !id.startsWith("fal/") || id.length <= 4) continue;
    const selector = row["selector"];
    if (typeof selector !== "string" || selector !== `stencil/${id}`) continue;
    const kind = row["kind"];
    if (typeof kind !== "string" || !Object.prototype.hasOwnProperty.call(ACCEPTED_KINDS, kind)) continue;
    if (seen.has(selector)) continue;
    seen.add(selector);
    const name = typeof row["name"] === "string" && row["name"] !== "" ? row["name"] : id;
    options.push({ selector, name, kind });
  }
  return options;
}

/**
 * Read the installed omp's hosted Stencil media model catalog on demand.
 * Runs in a neutral temp cwd with the owning host's sanitized provider env.
 * Never throws; returns `discovered: false` with a short sanitized reason on failure.
 */
export async function readMediaCatalog(
  { ompPath, env = process.env }: { ompPath: string | null; env?: NodeJS.ProcessEnv },
  run: OmpConfigRunner = execOmpConfigRunner(ompPath ?? ""),
): Promise<MediaCatalogSnapshot> {
  if (ompPath === null) {
    return { models: [], discovered: false, error: "omp binary not found" };
  }
  try {
    const stdout = await run(["models", "stencil", "--kind", "all", "--json"], {
      cwd: os.tmpdir(),
      env,
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return { models: [], discovered: false, error: "omp did not return a model list" };
    }
    const models = parseMediaCatalog(parsed);
    return models === null
      ? { models: [], discovered: false, error: "omp did not return a model list" }
      : { models, discovered: true, error: null };
  } catch {
    return { models: [], discovered: false, error: "Could not read hosted media catalog" };
  }
}
