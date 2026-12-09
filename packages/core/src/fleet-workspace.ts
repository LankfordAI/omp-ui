import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isWithin } from "./worktree";
import { FLEET_WORKSPACE_DIR_RE } from "./fleet-workspace-types";

export {
  FLEET_WORKSPACE_DIR_RE,
  isFleetEphemeralWorkspace,
  parseFleetEphemeralWorkspace,
  type FleetEphemeralWorkspace,
} from "./fleet-workspace-types";

/** A fresh canonical path for an ephemeral fleet workspace. Pure: creates nothing on disk. */
export function fleetWorkspaceDirPath(root: string, id?: string): string {
  const leaf = id !== undefined ? (id.startsWith("ws-") ? id : `ws-${id}`) : `ws-${randomUUID()}`;
  if (!FLEET_WORKSPACE_DIR_RE.test(leaf)) {
    throw new Error(`invalid fleet workspace directory id: ${leaf}`);
  }
  return path.join(path.resolve(root), leaf);
}

/** The fleet-workspaces root itself or anything inside it: never registrable as a Project. */
export function isInFleetWorkspacesRoot(root: string, candidate: string): boolean {
  return path.resolve(candidate) === path.resolve(root) || isWithin(root, candidate);
}

/** A canonical fleet workspace dir: a direct child of `root` matching `ws-<uuid>`. */
export function isCanonicalFleetWorkspaceDir(root: string, dir: string): boolean {
  const abs = path.resolve(dir);
  return path.dirname(abs) === path.resolve(root) && FLEET_WORKSPACE_DIR_RE.test(path.basename(abs));
}

/** Deletes one canonical fleet workspace dir. false = refused (not canonical); rm failures reject. */
export async function removeFleetWorkspaceDir(root: string, dir: string): Promise<boolean> {
  if (!isCanonicalFleetWorkspaceDir(root, dir)) return false;
  await fs.promises.rm(path.resolve(dir), { recursive: true, force: true });
  return true;
}

/**
 * Removes canonical `ws-*` dirs not retained by any active unsettled session record.
 * Never throws: a missing root resolves to []; per-entry failures are skipped.
 */
export async function sweepOrphanFleetWorkspaces(
  root: string,
  isRetained: (absPath: string) => boolean,
): Promise<string[]> {
  const resolvedRoot = path.resolve(root);
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(resolvedRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !FLEET_WORKSPACE_DIR_RE.test(entry.name)) continue;
    const abs = path.join(resolvedRoot, entry.name);
    if (isRetained(abs)) continue;
    try {
      await fs.promises.rm(abs, { recursive: true, force: true });
      removed.push(abs);
    } catch {
      // Hygiene only; the next boot retries.
    }
  }
  return removed;
}
