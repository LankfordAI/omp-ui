import * as fs from "node:fs/promises";
import * as path from "node:path";
import { BTW_ID_PATTERN, btwEntryFileName } from "./side-questions";

const missing = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Removes one side question from every session artifacts dir in a lineage: a
 * branched session can carry a copy. omp has no delete command; its store
 * re-reads the folder while no side question runs and treats a missing record
 * as deleted. The `.lock` file stays, because another process may hold it.
 * False when no record was found.
 */
export async function deleteSideQuestionFiles(
  lineageRoot: string,
  topicId: string,
): Promise<boolean> {
  if (!BTW_ID_PATTERN.test(topicId)) throw new Error("invalid side question id");
  let entries;
  try {
    entries = await fs.readdir(lineageRoot, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
  let removed = false;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(lineageRoot, entry.name, "btw-history");
    try {
      if (!(await fs.lstat(dir)).isDirectory()) continue;
      await fs.unlink(path.join(dir, btwEntryFileName(topicId)));
    } catch (error) {
      if (missing(error)) continue;
      throw error;
    }
    removed = true;
    await fs.rm(path.join(dir, `entry-${topicId}.title`), { force: true });
  }
  return removed;
}
