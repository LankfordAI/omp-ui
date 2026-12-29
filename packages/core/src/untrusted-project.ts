import { compareVersions } from "./semver";

/** The oldest omp binary that supports `--untrusted-project` (#1926). */
export const UNTRUSTED_PROJECT_MIN_OMP = "19.8.15";

/**
 * Throws when the installed omp version is missing or older than
 * {@link UNTRUSTED_PROJECT_MIN_OMP}. Unknown versions are refused so an
 * untrusted session can never silently start trusted.
 */
export function assertUntrustedSupported(version: string | null): void {
  if (version === null || compareVersions(version, UNTRUSTED_PROJECT_MIN_OMP) < 0) {
    throw new Error(`Untrusted sessions need omp ${UNTRUSTED_PROJECT_MIN_OMP} or later.`);
  }
}
