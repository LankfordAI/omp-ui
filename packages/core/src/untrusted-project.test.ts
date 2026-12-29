import { describe, expect, it } from "vitest";
import { UNTRUSTED_PROJECT_MIN_OMP, assertUntrustedSupported } from "./untrusted-project";
import { ompTuiArgs } from "./pty";
import { parseFleetInteractiveSpawnRequest, parseSpawnRequest } from "./spawn-request";
import { sessionToolAccess } from "./session-dispatch";

describe("untrusted-project core contracts (#1926)", () => {
  it("refuses older and unknown omp versions", () => {
    expect(() => assertUntrustedSupported(null)).toThrow(
      `Untrusted sessions need omp ${UNTRUSTED_PROJECT_MIN_OMP} or later.`,
    );
    expect(() => assertUntrustedSupported("19.8.14")).toThrow(
      `Untrusted sessions need omp ${UNTRUSTED_PROJECT_MIN_OMP} or later.`,
    );
    expect(() => assertUntrustedSupported("19.8.15")).not.toThrow();
    expect(() => assertUntrustedSupported("19.8.16")).not.toThrow();
  });

  it("includes --untrusted-project in ompTuiArgs only when requested", () => {
    expect(ompTuiArgs("/repo")).toEqual(["--cwd", "/repo", "--no-session"]);
    expect(ompTuiArgs("/repo", undefined, true)).toEqual([
      "--cwd",
      "/repo",
      "--no-session",
      "--untrusted-project",
    ]);
  });

  it("parses untrusted in both spawn request parsers and omits it when false", () => {
    const localTrue = parseSpawnRequest({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/repo",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      untrusted: true,
    });
    expect("untrusted" in localTrue && localTrue.untrusted).toBe(true);

    const localFalse = parseSpawnRequest({
      origin: "new",
      mode: "rpc-ui",
      projectCwd: "/repo",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      untrusted: false,
    });
    expect("untrusted" in localFalse).toBe(false);

    const fleetTrue = parseFleetInteractiveSpawnRequest({
      machineKey: "remote-1",
      projectCwd: "/repo",
      cols: 80,
      rows: 24,
      untrusted: true,
    });
    expect(fleetTrue.untrusted).toBe(true);

    const fleetFalse = parseFleetInteractiveSpawnRequest({
      machineKey: "remote-1",
      projectCwd: "/repo",
      cols: 80,
      rows: 24,
      untrusted: false,
    });
    expect("untrusted" in fleetFalse).toBe(false);
  });

  it("orders untrusted-project after sender checks and before enabled in sessionToolAccess", () => {
    expect(
      sessionToolAccess({ enabled: true, requestedByKind: "agent", untrusted: true }),
    ).toBe("agent-recursion");
    expect(
      sessionToolAccess({ enabled: true, requestedByKind: "webhook", untrusted: true }),
    ).toBe("external-sender");
    expect(
      sessionToolAccess({ enabled: true, requestedByKind: null, untrusted: true }),
    ).toBe("untrusted-project");
    expect(
      sessionToolAccess({ enabled: false, requestedByKind: null, untrusted: true }),
    ).toBe("untrusted-project");
  });
});
