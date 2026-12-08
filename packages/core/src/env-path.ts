import * as path from "node:path";

/** Returns the PATH value from `env`, resolving case-insensitively on Windows. */
export function readEnvPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform !== "win32") return env.PATH;
  const parts: string[] = [];
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PATH") {
      const value = env[key];
      if (value) parts.push(value);
    }
  }
  return parts.length > 0 ? parts.join(path.win32.delimiter) : undefined;
}

/**
 * Prepends `dirs` to PATH on `env` (mutating `env` in place and returning it).
 * On Windows, merges and removes every case-variant of PATH (e.g. `Path`, `PATH`,
 * `path`) before writing back under the first matched key (or `"Path"` when none
 * existed), preventing duplicate-key collisions in child environment blocks.
 * On POSIX, only the exact `"PATH"` key is read and written; `Path` is untouched.
 */
export function prependEnvPath(
  env: NodeJS.ProcessEnv,
  dirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const prefix = dirs.filter(Boolean);

  if (platform !== "win32") {
    const existing = env.PATH;
    env.PATH = [...prefix, ...(existing ? [existing] : [])].join(pathApi.delimiter);
    return env;
  }

  let targetKey: string | undefined;
  const existingParts: string[] = [];
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PATH") {
      targetKey ??= key;
      const value = env[key];
      if (value) existingParts.push(value);
      delete env[key];
    }
  }
  env[targetKey ?? "Path"] = [...prefix, ...existingParts].join(pathApi.delimiter);
  return env;
}
