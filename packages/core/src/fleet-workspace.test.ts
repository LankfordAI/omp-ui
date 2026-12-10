import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FLEET_WORKSPACE_DIR_RE,
  fleetWorkspaceDirPath,
  isCanonicalFleetWorkspaceDir,
  isFleetEphemeralWorkspace,
  isInFleetWorkspacesRoot,
  parseFleetEphemeralWorkspace,
  removeFleetWorkspaceDir,
  sweepOrphanFleetWorkspaces,
} from "./fleet-workspace";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const UUID_A = "11111111-2222-4333-8444-555555555555";
const UUID_B = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const UUID_C = "99999999-8888-4777-8666-555555555555";

describe("fleet-workspace", () => {
  it("builds canonical ws-<uuid> paths and rejects malformed ids", () => {
    const root = makeTempDir("fleet-ws-root-");
    const generated = fleetWorkspaceDirPath(root);
    expect(path.dirname(generated)).toBe(path.resolve(root));
    expect(FLEET_WORKSPACE_DIR_RE.test(path.basename(generated))).toBe(true);
    expect(fs.existsSync(generated)).toBe(false);

    expect(fleetWorkspaceDirPath(root, UUID_A)).toBe(path.join(path.resolve(root), `ws-${UUID_A}`));
    expect(fleetWorkspaceDirPath(root, `ws-${UUID_A}`)).toBe(path.join(path.resolve(root), `ws-${UUID_A}`));

    for (const bad of ["", "not-a-uuid", "../escape", `ws-${UUID_A}/nested`, "ws-1234"]) {
      expect(() => fleetWorkspaceDirPath(root, bad), bad).toThrow(/invalid fleet workspace directory id/);
    }
  });

  it("identifies paths inside the fleet-workspaces root", () => {
    const parent = makeTempDir("fleet-ws-parent-");
    const root = path.join(parent, "fleet-workspaces");
    const sibling = path.join(parent, "fleet-workspaces-other");

    expect(isInFleetWorkspacesRoot(root, root)).toBe(true);
    expect(isInFleetWorkspacesRoot(root, path.join(root, `ws-${UUID_A}`))).toBe(true);
    expect(isInFleetWorkspacesRoot(root, path.join(root, `ws-${UUID_A}`, "sub"))).toBe(true);
    expect(isInFleetWorkspacesRoot(root, parent)).toBe(false);
    expect(isInFleetWorkspacesRoot(root, sibling)).toBe(false);
  });

  it("recognizes only direct ws-<uuid> children as canonical workspace dirs", () => {
    const parent = makeTempDir("fleet-ws-canon-");
    const root = path.join(parent, "fleet-workspaces");
    const valid = path.join(root, `ws-${UUID_A}`);

    expect(isCanonicalFleetWorkspaceDir(root, valid)).toBe(true);
    expect(isCanonicalFleetWorkspaceDir(root, root)).toBe(false);
    expect(isCanonicalFleetWorkspaceDir(root, path.join(valid, "nested"))).toBe(false);
    expect(isCanonicalFleetWorkspaceDir(root, path.join(root, "not-canonical"))).toBe(false);
    expect(isCanonicalFleetWorkspaceDir(root, path.join(parent, `ws-${UUID_A}`))).toBe(false);
  });

  it("removes a canonical workspace dir and refuses outside-root or non-canonical paths", async () => {
    const parent = makeTempDir("fleet-ws-rm-");
    const root = path.join(parent, "fleet-workspaces");
    const canonical = path.join(root, `ws-${UUID_A}`);
    const nonCanonical = path.join(root, "keep-me");
    const outside = path.join(parent, `ws-${UUID_B}`);

    fs.mkdirSync(canonical, { recursive: true });
    fs.writeFileSync(path.join(canonical, "file.txt"), "data");
    fs.mkdirSync(nonCanonical, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });

    expect(await removeFleetWorkspaceDir(root, outside)).toBe(false);
    expect(fs.existsSync(outside)).toBe(true);

    expect(await removeFleetWorkspaceDir(root, nonCanonical)).toBe(false);
    expect(fs.existsSync(nonCanonical)).toBe(true);

    expect(await removeFleetWorkspaceDir(root, root)).toBe(false);
    expect(fs.existsSync(root)).toBe(true);

    expect(await removeFleetWorkspaceDir(root, canonical)).toBe(true);
    expect(fs.existsSync(canonical)).toBe(false);
  });

  it("sweeps stale orphan ws-<uuid> dirs while preserving retained active/fresh dirs and non-ws entries", async () => {
    const parent = makeTempDir("fleet-ws-sweep-");
    const missingRoot = path.join(parent, "does-not-exist");
    expect(await sweepOrphanFleetWorkspaces(missingRoot, () => false)).toEqual([]);

    const root = path.join(parent, "fleet-workspaces");
    const activeDir = path.join(root, `ws-${UUID_A}`);
    const freshDir = path.join(root, `ws-${UUID_B}`);
    const orphanDir = path.join(root, `ws-${UUID_C}`);
    const strayDir = path.join(root, "stray-dir");
    const strayFile = path.join(root, `ws-00000000-0000-4000-8000-000000000000`);

    fs.mkdirSync(activeDir, { recursive: true });
    fs.mkdirSync(freshDir, { recursive: true });
    fs.mkdirSync(orphanDir, { recursive: true });
    fs.mkdirSync(strayDir, { recursive: true });
    fs.writeFileSync(strayFile, "not a dir");

    const retained = new Set([path.resolve(activeDir), path.resolve(freshDir)]);
    const removed = await sweepOrphanFleetWorkspaces(root, (abs) => retained.has(abs));

    expect(removed).toEqual([path.resolve(orphanDir)]);
    expect(fs.existsSync(activeDir)).toBe(true);
    expect(fs.existsSync(freshDir)).toBe(true);
    expect(fs.existsSync(orphanDir)).toBe(false);
    expect(fs.existsSync(strayDir)).toBe(true);
    expect(fs.existsSync(strayFile)).toBe(true);
  });

  it("validates optional syncId on FleetEphemeralWorkspace while keeping legacy records valid", () => {
    const base = {
      workspacePath: `/tmp/ws-${UUID_A}`,
      projectName: "demo",
      originRepositoryKey: "github.com/acme/demo",
      originProjectCwd: "/local/demo",
      originInstanceId: "inst-1",
      originBaseSha: "a".repeat(40),
      ephemeralBaseSha: "b".repeat(40),
      branch: "omp-ui/demo",
    };
    expect(isFleetEphemeralWorkspace(base)).toBe(true);
    expect(parseFleetEphemeralWorkspace({ ...base, syncId: "sync-123" }).syncId).toBe("sync-123");
    expect(parseFleetEphemeralWorkspace({ ...base, syncId: null }).syncId).toBeNull();
    expect(isFleetEphemeralWorkspace({ ...base, syncId: "../escape" })).toBe(false);
  });
});
