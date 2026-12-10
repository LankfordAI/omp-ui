import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as yaml from "js-yaml";
import { resolveProfile } from "./paths";
import { compareVersions } from "./semver";

import {
  formatModelRole,
  parseModelRole,
  type ModelRole,
} from "./model-role";

/** Re-exported to keep the @omp-ui/core surface unchanged. */
export { formatModelRole, parseModelRole, type ModelRole };

/**
 * Reads the two facts omp-ui needs out of omp's own config: whether the advisor
 * is on by default, and which model the `advisor` role is bound to.
 *
 * omp has no runtime surface for either (v17.1.8): `get_state` reports no
 * advisor field, and `/advisor` accepts only on/off/status/dump/configure — no
 * `model` subcommand. So the default has to be read off disk, and a per-session
 * override has to be injected at spawn as a `--config` overlay.
 *
 * The parser is deliberately not a YAML implementation. It reads exactly two
 * shapes out of `config.yml` — `advisor.enabled` and `modelRoles.advisor` —
 * both of which omp writes as a plain nested scalar. Anything it cannot
 * recognise degrades to "unset" rather than throwing: a missing default only
 * costs a neutral toggle, while a thrown error would break tab boot.
 */

export interface OmpAdvisorDefaults {
  /** `advisor.enabled` — omp's own schema default is false. */
  enabled: boolean;
  /**
   * `modelRoles.advisor`. Null when unset: omp then resolves the `slow`
   * priority chain in code, and there is no literal for omp-ui to display.
   */
  role: ModelRole | null;
}

/**
 * omp's agent config directory (`~/.omp/agent`, or the active profile's).
 * Mirrors pi-utils `getAgentDir()`; `PI_CODING_AGENT_DIR` applies only to the
 * default profile, exactly as in {@link getSessionsRoot}.
 */
export function getOmpAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const profile = resolveProfile(env);
  const configName = env.PI_CONFIG_DIR || ".omp";
  const configRoot = profile
    ? path.join(os.homedir(), configName, "profiles", profile)
    : path.join(os.homedir(), configName);
  if (!profile && env.PI_CODING_AGENT_DIR) return path.resolve(env.PI_CODING_AGENT_DIR);
  return path.join(configRoot, "agent");
}

/** omp reads `config.yml` first, then `config.yaml` — same order here. */
const CONFIG_FILENAMES = ["config.yml", "config.yaml"] as const;

/** Strips `#` comments outside quotes and the trailing newline.
 * Shared with the models-file reader; kept off the public core index. */
export function scalar(raw: string): string {
  let out = "";
  let quote: string | undefined;
  for (const char of raw) {
    if (quote !== undefined) {
      if (char === quote) quote = undefined;
      out += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      continue;
    }
    if (char === "#") break;
    out += char;
  }
  const trimmed = out.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    if ((first === '"' || first === "'") && trimmed.endsWith(first)) return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Pulls `<parent>:` → `  <key>: <value>` out of a YAML mapping. Only two-level
 * nesting is recognised, which is all omp writes for these keys, and indentation
 * is compared against the parent's so a same-named key under a different parent
 * cannot be mistaken for a hit.
 */
function nestedScalar(text: string, parent: string, key: string): string | undefined {
  const lines = text.split(/\r?\n/);
  let parentIndent: number | null = null;
  for (const line of lines) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (parentIndent !== null) {
      // Dedent to the parent's level or beyond ends the block.
      if (indent <= parentIndent) {
        parentIndent = null;
      } else {
        const body = line.trimStart();
        if (body.startsWith(`${key}:`)) return scalar(body.slice(key.length + 1));
        continue;
      }
    }
    const body = line.trimStart();
    if (indent === 0 && body.startsWith(`${parent}:`)) {
      // `advisor: {enabled: true}` flow style is not emitted by omp; an inline
      // value here means the key is a scalar, not a mapping, so skip it.
      if (scalar(body.slice(parent.length + 1)) !== "") continue;
      parentIndent = indent;
    }
  }
  return undefined;
}

/** The global agent-config layer alone (config.yml wins over config.yaml, as in omp). */
function globalLayer(env: NodeJS.ProcessEnv): string[] {
  const agentDir = getOmpAgentDir(env);
  for (const name of CONFIG_FILENAMES) {
    const text = readConfigText(path.join(agentDir, name));
    if (text !== null) return [text];
  }
  return [];
}

/** The config layers omp merges, lowest priority first; missing files drop out. */
function configLayers(projectCwd: string, env: NodeJS.ProcessEnv): string[] {
  const texts = globalLayer(env);
  const project = readConfigText(path.join(projectCwd, ".omp", "config.yml"));
  if (project !== null) texts.push(project);
  return texts;
}

function readConfigText(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

/**
 * The effective value of `<parent>.<key>` across omp's config layers: the
 * global agent config overlaid by the project's `.omp/config.yml`, later
 * layers winning. A null `projectCwd` reads the global layer alone (the
 * project overlay makes no sense without a project). Never throws — an
 * unreadable or unparsable layer just contributes nothing.
 */
export function readLayeredConfigScalar(
  projectCwd: string | null,
  parent: string,
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const layers = projectCwd === null ? globalLayer(env) : configLayers(projectCwd, env);
  let resolved: string | undefined;
  for (const text of layers) {
    const value = nestedScalar(text, parent, key);
    if (value !== undefined) resolved = value;
  }
  return resolved;
}

/**
 * Reads the first existing config file (`config.yml` else `config.yaml`) in `dir`.
 * ENOENT skips cleanly; any other I/O error returns `{ ok: false, path, reason }`.
 */
function readLayerFile(
  dir: string,
): { ok: true; path: string; text: string } | { ok: true; path: null } | { ok: false; path: string; reason: string } {
  for (const name of CONFIG_FILENAMES) {
    const filePath = path.join(dir, name);
    try {
      const text = fs.readFileSync(filePath, "utf8");
      return { ok: true, path: filePath, text };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") continue;
      return {
        ok: false,
        path: filePath,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return { ok: true, path: null };
}

/**
 * omp 19.4.11 changed `disabledExtensions` layer semantics: a project or
 * `--config` list now adds to the global one instead of replacing it, an empty
 * list still clears every lower layer, and the new `enabledExtensions` key
 * (also unioned across layers) subtracts from the result — an id named there
 * stays enabled even where another layer disables it (upstream #22389). Below
 * this version, `disabledExtensions` replaced across layers and
 * `enabledExtensions` did not exist.
 */
export const EXTENSION_LIST_UNION_MIN_OMP = "19.4.11";

/** Unknown version is unsupported: a binary we cannot identify may predate the union change. */
export function supportsExtensionListUnion(ompVersion: string | null): boolean {
  return ompVersion !== null && compareVersions(ompVersion, EXTENSION_LIST_UNION_MIN_OMP) >= 0;
}

export type DisabledExtensionsRead =
  | {
      /** Extension ids omp actually disables (clearing and `enabledExtensions` subtraction applied). */
      ok: true;
      disabled: string[];
      /** Union of every layer's `disabledExtensions` after clearing, before subtraction. */
      disabledUnion: string[];
      /** Union of every layer's `enabledExtensions` ids; empty below 19.4.11. */
      enabled: string[];
    }
  | { ok: false; path: string; reason: string };

/** Reads one top-level key out of a parsed config-layer mapping as a string array. */
function readTopLevelStringArray(
  record: Record<string, unknown>,
  key: string,
): { value: string[] } | { error: string } | undefined {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  const raw = record[key];
  if (!Array.isArray(raw) || !raw.every((item): item is string => typeof item === "string")) {
    return { error: `expected "${key}" to be an array of strings` };
  }
  return { value: raw };
}

/**
 * Reads omp's extension enable/disable facts for `projectCwd` from its own
 * config layers (global `config.yml`/`config.yaml`, then project
 * `.omp/config.yml`/`.omp/config.yaml`) under the semantics the given binary
 * version applies (see {@link supportsExtensionListUnion}):
 * - ≥ 19.4.11: `disabled` is the union of every layer's non-empty
 *   `disabledExtensions` — an empty list at any layer clears everything below
 *   it — already minus the union of every layer's `enabledExtensions`, and
 *   `enabled` carries that union so a caller adding its own disables (a
 *   `--config` overlay) can subtract them too;
 * - older (and unknown) versions: `disabled` is the last layer that defines
 *   `disabledExtensions`, `enabled` is empty (`enabledExtensions` did not exist).
 * Returns `ok: false` with the offending path when a layer cannot be read or
 * parses badly, so callers fail closed instead of guessing.
 */
export function readEffectiveDisabledExtensions(
  projectCwd: string | null,
  ompVersion: string | null,
  env: NodeJS.ProcessEnv = process.env,
): DisabledExtensionsRead {
  const dirs: string[] = [getOmpAgentDir(env)];
  if (projectCwd !== null) {
    dirs.push(path.join(projectCwd, ".omp"));
  }
  const union = supportsExtensionListUnion(ompVersion);

  // Union mode accumulates across layers (an empty list wipes what came before);
  // replace mode keeps only the last layer that defines the key.
  const accumulated: string[] = [];
  const enabled = new Set<string>();
  let replaced: string[] | undefined;

  for (const dir of dirs) {
    const layer = readLayerFile(dir);
    if (!layer.ok) return layer;
    if (layer.path === null) continue;

    let parsed: unknown;
    try {
      parsed = yaml.load(layer.text);
    } catch (err) {
      return {
        ok: false,
        path: layer.path,
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    // Empty or comment-only YAML file parses to undefined or null → empty mapping.
    if (parsed === undefined || parsed === null) continue;

    if (typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        ok: false,
        path: layer.path,
        reason: "expected a YAML mapping at document root",
      };
    }
    const record = parsed as Record<string, unknown>;

    if (union) {
      const disabledHere = readTopLevelStringArray(record, "disabledExtensions");
      if (disabledHere && "error" in disabledHere) {
        return { ok: false, path: layer.path, reason: disabledHere.error };
      }
      if (disabledHere !== undefined) {
        // An empty list clears every lower layer (upstream's `listReplacedBy`).
        if (disabledHere.value.length === 0) accumulated.length = 0;
        else for (const id of disabledHere.value) if (!accumulated.includes(id)) accumulated.push(id);
      }
      const enabledHere = readTopLevelStringArray(record, "enabledExtensions");
      if (enabledHere && "error" in enabledHere) {
        return { ok: false, path: layer.path, reason: enabledHere.error };
      }
      if (enabledHere !== undefined) {
        for (const id of enabledHere.value) enabled.add(id);
      }
    } else {
      const disabledHere = readTopLevelStringArray(record, "disabledExtensions");
      if (disabledHere && "error" in disabledHere) {
        return { ok: false, path: layer.path, reason: disabledHere.error };
      }
      // `enabledExtensions` predates nothing here: an older binary ignores a
      // key it never registered, so a malformed one must not fail this read.
      if (disabledHere !== undefined) replaced = [...disabledHere.value];
    }
  }

  // Replace mode has no union or subtraction to report: the winning layer's own
  // list is everything (issue #1688 gates both on 19.4.11).
  const disabled = union ? accumulated.filter((id) => !enabled.has(id)) : (replaced ?? []);
  const disabledUnion = union ? [...accumulated] : [...disabled];
  return { ok: true, disabled, disabledUnion, enabled: [...enabled] };
}

export interface LayeredList {
  /** undefined = no key at this layer; null = layer unreadable/unparsable. */
  value: string[] | null | undefined;
}

/**
 * Reads a YAML string-array key (`<parent>.<key>: [a, b]` or a block
 * sequence) per layer of omp's config precedence, distinguishing absent /
 * present-list / unreadable layers (issue #1431). A minimal parser over the
 * same line reader {@link readLayeredConfigScalar} uses — no new dependency.
 * Flow style (`[a, b]`) and block style are both recognized; anything else
 * under the key reads as an unparsable layer (null), so a caller can fail
 * closed instead of guessing.
 */
export function readLayeredConfigLists(
  projectCwd: string | null,
  parent: string,
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): { layers: LayeredList[]; anyError: boolean } {
  const texts = projectCwd === null ? globalLayer(env) : configLayers(projectCwd, env);
  const layers: LayeredList[] = [];
  let anyError = false;
  for (const text of texts) {
    const parsed = nestedList(text, parent, key);
    if (parsed === null) {
      anyError = true;
      layers.push({ value: null });
      continue;
    }
    layers.push({ value: parsed });
  }
  return { layers, anyError };
}

/**
 * Reads `<parent>.<key>` as a string array out of one config layer's text.
 * undefined = the key is absent at this layer; null = present but not a
 * recognizable string array; otherwise the strings of the list.
 */
function nestedList(text: string, parent: string, key: string): string[] | null | undefined {
  const lines = text.split(/\r?\n/);
  let parentIndent: number | null = null;
  let listIndent: number | null = null;
  const items: string[] = [];
  let seen = false;
  for (const line of lines) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    if (listIndent !== null) {
      // A less-indented line ends the block sequence.
      if (indent >= listIndent) {
        const body = line.trimStart();
        if (body.startsWith("- ")) {
          const item = scalar(body.slice(2));
          if (item.length > 0) items.push(item);
          continue;
        }
        return null;
      }
      listIndent = null;
    }
    if (parentIndent !== null) {
      if (indent <= parentIndent) {
        parentIndent = null;
        // Fall through: this line may open the key at its own level.
      } else {
        const body = line.trimStart();
        if (body.startsWith(`${key}:`)) {
          const rest = scalar(body.slice(key.length + 1));
          seen = true;
          if (rest === "") {
            // Block sequence: collect the `- ` lines that follow.
            listIndent = indent + 1;
            continue;
          }
          return parseFlowList(rest);
        }
        continue;
      }
    }
    const body = line.trimStart();
    if (indent === 0 && body.startsWith(`${parent}:`)) {
      if (scalar(body.slice(parent.length + 1)) !== "") continue;
      parentIndent = indent;
    }
  }
  return seen ? items : undefined;
}

/**
 * `[a, b]` flow style, or null when the scalar is not a recognizable list.
 * Splits on commas outside quotes: a skill name may itself contain a comma
 * (`"a, b"`), and a naive split would corrupt the merged ignore list — which
 * then REPLACES omp's whole value, so a corrupted entry silently changes
 * which skills load instead of failing closed.
 */
function parseFlowList(rest: string): string[] | null {
  if (!rest.startsWith("[") || !rest.endsWith("]")) return null;
  const inner = rest.slice(1, -1).trim();
  if (inner === "") return [];
  const items: string[] = [];
  let quote: string | undefined;
  let part = "";
  for (const char of inner) {
    if (quote !== undefined) {
      part += char;
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      part += char;
      continue;
    }
    if (char === ",") {
      const item = scalar(part);
      if (item.length === 0) return null;
      items.push(item);
      part = "";
      continue;
    }
    part += char;
  }
  const last = scalar(part);
  if (last.length === 0) return null;
  items.push(last);
  return items;
}

/**
 * omp's effective advisor defaults for `projectCwd`: the global agent config,
 * overlaid by the project's `.omp/config.yml` (which wins, matching omp's own
 * layer order).
 */
export function readOmpAdvisorDefaults(
  projectCwd: string,
  env: NodeJS.ProcessEnv = process.env,
): OmpAdvisorDefaults {
  const merged: OmpAdvisorDefaults = { enabled: false, role: null };
  for (const text of configLayers(projectCwd, env)) {
    const enabled = nestedScalar(text, "advisor", "enabled");
    if (enabled === "true") merged.enabled = true;
    else if (enabled === "false") merged.enabled = false;
    const role = nestedScalar(text, "modelRoles", "advisor");
    if (role !== undefined) merged.role = parseModelRole(role);
  }
  return merged;
}

/**
 * The first of `roles` that `projectCwd`'s effective config actually binds —
 * omp's own role-chain semantics, where an earlier role wins and an unset one
 * falls through. Null when the config names none of them, which the caller
 * spells as "let omp resolve its own".
 */
export function readOmpModelRole(
  projectCwd: string,
  roles: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ModelRole | null {
  const layers = configLayers(projectCwd, env);
  for (const role of roles) {
    // Later layers win, so the project's value overrides the global one.
    let resolved: ModelRole | null = null;
    for (const text of layers) {
      const value = nestedScalar(text, "modelRoles", role);
      if (value !== undefined) resolved = parseModelRole(value);
    }
    if (resolved !== null) return resolved;
  }
  return null;
}
