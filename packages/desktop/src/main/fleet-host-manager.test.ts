import { describe, expect, it, vi } from "vitest";
import {
  CH,
  EXEC_LOCAL_REFUSAL,
  FLEET_APP_NO_RELEASE_DETAIL,
  LOCAL_MACHINE_KEY,
  PROJECT_LOCAL_REFUSAL,
  type FleetHostProject,
  type FleetHostReport,
  type RemoteInstanceSummary,
} from "@omp-ui/core";
import { FleetHostManager, type FleetHostManagerDeps } from "./fleet-host-manager";

const NOW = 1_000_000;

function project(patch: Partial<FleetHostProject> = {}): FleetHostProject {
  return {
    path: "/work/app",
    name: "app",
    repositoryKey: "github.com/acme/app",
    headCommit: "abc",
    providerReady: true,
    advisor: false,
    advisorModel: null,
    ...patch,
  };
}

function report(projects: FleetHostProject[], patch: Partial<FleetHostReport> = {}): FleetHostReport {
  return {
    instanceId: "id",
    label: "host",
    version: "1.0.0",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    cpuUtilization: 0.1,
    totalMemoryBytes: 100,
    availableMemoryBytes: 80,
    liveSessions: 0,
    runningTurns: 0,
    sampledAt: NOW,
    projects,
    user: "austin",
    projectRoots: [],
    os: { name: "Fedora Linux 44 (Workstation Edition)", version: "44" },
    packageManagers: [{ name: "dnf", path: "/usr/bin/dnf", onPath: true }],
    ompVersion: null,
    ompPath: null,
    ompPinned: false,
    ompBelowMinimum: false,
    packageFormat: null,
    appLatestVersion: null,
    appUpdateStaged: false,
    modelFavorites: [],
    ...patch,
  };
}

function remote(id: string, patch: Partial<RemoteInstanceSummary> = {}): RemoteInstanceSummary {
  return {
    id,
    nickname: `box-${id}`,
    url: `http://${id}:4677`,
    status: "joined",
    error: null,
    version: "1.0.0",
    projects: [],
    modelFavorites: [],
    ...patch,
  };
}

describe("FleetHostManager inventory", () => {
  it("builds localMachine() without probing any remote instance", async () => {
    const request = vi.fn(async () => {
      throw new Error("remote should not be contacted");
    });
    const probeSsh = vi.fn(async () => true);
    const manager = new FleetHostManager({
      localReport: async () => report([project()]),
      remotes: () => [remote("r1")],
      request,
      preferences: () => ({ [LOCAL_MACHINE_KEY]: "prefer" }),
      requesterBase: () => ({ instanceId: "dispatcher", label: "desk" }),
      probeSsh,
      providerKeyValue: () => null,
      readProjectCopy: async () => {
        throw new Error("not wired");
      },
      now: () => NOW,
    });

    const local = await manager.localMachine();
    expect(local).toMatchObject({
      key: LOCAL_MACHINE_KEY,
      nickname: null,
      status: "ready",
      preference: "prefer",
      receivedAt: NOW,
      address: null,
      sshReachable: null,
      maintenance: null,
    });
    expect(request).not.toHaveBeenCalled();
    expect(probeSsh).not.toHaveBeenCalled();
  });

  it("reports a member without fleet:hostReport as unsupported", async () => {
    const manager = new FleetHostManager({
      localReport: async () => report([project()]),
      remotes: () => [remote("old")],
      request: async (_id, channel) => {
        if (channel === CH.fleetHostReport) throw new Error("unknown channel fleet:hostReport");
        return null;
      },
      preferences: () => ({}),
      requesterBase: () => ({ instanceId: "dispatcher", label: "desk" }),
      probeSsh: async () => true,
      providerKeyValue: () => null,
      readProjectCopy: async () => {
        throw new Error("not wired");
      },
      now: () => NOW,
    });
    const [local, old] = await manager.machines();
    expect(local).toMatchObject({ key: LOCAL_MACHINE_KEY, status: "ready", nickname: null, receivedAt: NOW });
    expect(old).toMatchObject({ key: "old", status: "unsupported", error: "update omp-ui on this instance to use Fleet", report: null });
  });
});

describe("FleetHostManager fleet ladder (issue #901)", () => {
  /** One joined member r1 ("box-r1"), answering whatever `answer` returns per channel. */
  function ladder(
    answer: (channel: string, args: unknown[]) => Promise<unknown>,
    remotes = [remote("r1")],
    providerKeyValue: (envName: string) => string | null = () => null,
    readProjectCopy: FleetHostManagerDeps["readProjectCopy"] = async () => {
      throw new Error("not wired in this fixture");
    },
  ) {
    const request = vi.fn(async (_id: string, channel: string, args: unknown[]) => {
      if (channel === CH.fleetHostReport) return report([project({ path: "/srv/app" })]);
      return answer(channel, args);
    });
    const manager = new FleetHostManager({
      localReport: async () => report([project()]),
      remotes: () => remotes,
      request,
      preferences: () => ({}),
      requesterBase: () => ({ instanceId: "dispatcher", label: "desk" }),
      probeSsh: async () => true,
      providerKeyValue,
      readProjectCopy,
      now: () => NOW,
      uuid: () => "u",
    });
    const sent = (channel: string) => request.mock.calls.filter(([, ch]) => ch === channel).map(([id, , args]) => ({ id, args }));
    return { manager, request, sent };
  }

  it("reports each ready member's rung and null for this computer and silent members", async () => {
    const answering = ladder(async (channel) => (channel === CH.fleetGrantRung ? { rung: "full", ceiling: "manage", execEnabled: false } : null));
    const machines = await answering.manager.machines();
    expect(machines.find((m) => m.key === LOCAL_MACHINE_KEY)?.grantRung).toBeNull();
    expect(machines.find((m) => m.key === "r1")).toMatchObject({ status: "ready", grantRung: "full", grantCeiling: "manage", memberExecEnabled: false });
    expect(answering.sent(CH.fleetGrantRung)).toEqual([
      { id: "r1", args: [{ instanceId: "dispatcher", label: "desk", kind: "user", sourceTabId: null }] },
    ]);

    const older = ladder(async () => {
      throw new Error("unknown channel fleet:grantRung");
    });
    expect((await older.manager.machines()).find((m) => m.key === "r1")).toMatchObject({ status: "ready", grantRung: null, grantCeiling: null, memberExecEnabled: null });
  });

  it("refuses exec on this computer without contacting anyone", async () => {
    const h = ladder(async () => ({ status: "accepted" }));
    for (const machine of ["this computer", "This Computer"]) {
      expect(await h.manager.exec("tab-1", { machine, command: "uname -a", cwd: null, timeoutMs: null, detach: false })).toEqual({
        status: "refused",
        reason: EXEC_LOCAL_REFUSAL,
      });
    }
    expect(h.sent(CH.fleetExec)).toEqual([]);
  });

  it("sends exec to the member by nickname with the agent's claimed identity and returns its outcome", async () => {
    const outcome = { status: "accepted", exitCode: 0, stdout: "Linux\n", stderr: "", truncated: false, timedOut: false };
    const h = ladder(async (channel) => (channel === CH.fleetExec ? outcome : null));
    expect(await h.manager.exec("tab-1", { machine: "BOX-R1", command: "uname", cwd: "/srv", timeoutMs: 500, detach: false })).toEqual(outcome);
    expect(h.sent(CH.fleetExec)).toEqual([
      {
        id: "r1",
        args: [
          expect.objectContaining({
            command: "uname",
            cwd: "/srv",
            timeoutMs: 500,
            requester: { instanceId: "dispatcher", label: "desk", kind: "agent", sourceTabId: "tab-1" },
          }),
        ],
      },
    ]);
  });

  it("refuses an unknown machine and passes the member's refusal through as an outcome", async () => {
    const h = ladder(async (channel) => (channel === CH.fleetExec ? { status: "refused", reason: "fleet exec is off on this machine" } : null));
    const unknown = await h.manager.exec("tab-1", { machine: "nowhere", command: "true", cwd: null, timeoutMs: null, detach: false });
    expect(unknown).toEqual({ status: "refused", reason: expect.stringContaining("box-r1") });
    expect(await h.manager.exec("tab-1", { machine: "box-r1", command: "true", cwd: null, timeoutMs: null, detach: false })).toEqual({
      status: "refused",
      reason: "On box-r1: fleet exec is off on this machine",
    });
  });

  it("turns a silent member into a refusal after the 45 s bound", async () => {
    vi.useFakeTimers();
    try {
      const h = ladder((channel) => (channel === CH.fleetExec ? new Promise(() => {}) : Promise.resolve(null)));
      const pending = h.manager.exec("tab-1", { machine: "box-r1", command: "sleep 99", cwd: null, timeoutMs: null, detach: false });
      await vi.advanceTimersByTimeAsync(45_000);
      expect(await pending).toEqual({ status: "refused", reason: "On box-r1: no answer within 45 s" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses this computer on remoteProjectManage() with PROJECT_LOCAL_REFUSAL and forwards remote verbs (#1629)", async () => {
    const h = ladder(async (channel) => (channel === CH.fleetProjectManage ? { status: "accepted", path: "/srv/repos/app", headCommit: null } : null));
    for (const machine of ["this computer", "This Computer"]) {
      expect(
        await h.manager.remoteProjectManage("tab-1", { machine, verb: "register", repositoryUrl: null, path: "/x" }),
      ).toEqual({
        status: "refused",
        reason: PROJECT_LOCAL_REFUSAL,
      });
    }
    expect(h.sent(CH.fleetProjectManage)).toEqual([]);

    expect(
      await h.manager.remoteProjectManage("tab-1", { machine: "box-r1", verb: "clone", repositoryUrl: "https://github.com/acme/app", path: null }),
    ).toMatchObject({ status: "accepted", path: "/srv/repos/app" });
    expect(h.sent(CH.fleetProjectManage)).toEqual([
      { id: "r1", args: [expect.objectContaining({ verb: "clone", repositoryUrl: "https://github.com/acme/app" })] },
    ]);
  });

  it("sends the freshly typed secret in one grant raise, and nothing for an unknown member", async () => {
    const h = ladder(async (channel) => (channel === CH.fleetGrantRaise ? { ok: true, rung: "manage" } : null));
    expect(await h.manager.requestGrant("ghost", "manage", "s3cret")).toEqual({ ok: false, reason: expect.any(String) });
    expect(h.sent(CH.fleetGrantRaise)).toEqual([]);
    expect(await h.manager.requestGrant("r1", "manage", "s3cret")).toEqual({ ok: true, rung: "manage" });
    expect(h.sent(CH.fleetGrantRaise)).toEqual([
      { id: "r1", args: [{ requester: { instanceId: "dispatcher", label: "desk", kind: "user", sourceTabId: null }, targetRung: "manage", credential: "s3cret" }] },
    ]);
  });

  it("prefixes the member's grant-raise refusal with the machine name (#1398)", async () => {
    const h = ladder(async (channel) =>
      channel === CH.fleetGrantRaise ? { ok: false, reason: "the token or password does not match this machine" } : null,
    );
    expect(await h.manager.requestGrant("r1", "manage", "nope")).toEqual({
      ok: false,
      reason: "On box-r1: the token or password does not match this machine",
    });
  });

  it("refuses a grant request to a member that is not joined", async () => {
    const h = ladder(async () => ({ ok: true, rung: "manage" }), [remote("r1", { status: "unreachable" })]);
    expect(await h.manager.requestGrant("r1", "manage", "s3cret")).toEqual({ ok: false, reason: expect.stringContaining("not joined") });
    expect(h.sent(CH.fleetGrantRaise)).toEqual([]);
  });

  const execArgs = { machine: "box-r1", command: "dnf -y install ripgrep", cwd: null, timeoutMs: null, detach: true };

  it("starts a detached exec on fleet:execDetach with the agent's identity and refuses this computer", async () => {
    const h = ladder(async (channel) => (channel === CH.fleetExecDetach ? { status: "accepted", execId: "e-1" } : null));
    expect(await h.manager.execDetach("tab-1", { ...execArgs, machine: "this computer" })).toEqual({
      status: "refused",
      reason: EXEC_LOCAL_REFUSAL,
    });
    expect(await h.manager.execDetach("tab-1", execArgs)).toEqual({ status: "accepted", execId: "e-1" });
    expect(h.sent(CH.fleetExecDetach)).toEqual([
      {
        id: "r1",
        args: [
          {
            command: "dnf -y install ripgrep",
            cwd: null,
            timeoutMs: null,
            requester: { instanceId: "dispatcher", label: "desk", kind: "agent", sourceTabId: "tab-1" },
          },
        ],
      },
    ]);
    expect(h.sent(CH.fleetExec)).toEqual([]);
  });

  it("polls on fleet:execPoll with the 25 s default wait and refuses this computer", async () => {
    const answer = { status: "accepted", execId: "e-1", state: "running", exitCode: null, stdout: "", stderr: "", truncated: false, elapsedMs: 1_000 };
    const h = ladder(async (channel) => (channel === CH.fleetExecPoll ? answer : null));
    expect(await h.manager.execPoll("tab-1", { machine: "this computer", execId: "e-1", cancel: false, waitMs: null })).toMatchObject({
      status: "refused",
    });
    expect(await h.manager.execPoll("tab-1", { machine: "box-r1", execId: "e-1", cancel: true, waitMs: null })).toEqual(answer);
    expect(h.sent(CH.fleetExecPoll)).toEqual([
      {
        id: "r1",
        args: [
          {
            execId: "e-1",
            waitMs: 25_000,
            cancel: true,
            requester: { instanceId: "dispatcher", label: "desk", kind: "agent", sourceTabId: "tab-1" },
          },
        ],
      },
    ]);
  });

  it("maps an older member's unknown channel on detach and poll to update text", async () => {
    const h = ladder(async (channel) => {
      throw new Error(`unknown channel ${channel}`);
    });
    const update = { status: "refused", reason: "box-r1 runs an omp-ui without detached exec; update omp-ui there" };
    expect(await h.manager.execDetach("tab-1", execArgs)).toEqual(update);
    expect(await h.manager.execPoll("tab-1", { machine: "box-r1", execId: "e-1", cancel: false, waitMs: 0 })).toEqual(update);
  });

  it("refuses a Provider key rollout to this computer, an unknown member, and an unjoined one without sending", async () => {
    const h = ladder(async () => ({ status: "accepted", installed: [], failed: [] }), [remote("r1"), remote("r2", { status: "unreachable" })], () => "sk-x");
    expect(await h.manager.rolloutProviderKeys(LOCAL_MACHINE_KEY, ["OPENAI_API_KEY"])).toEqual({
      status: "refused",
      reason: "Provider keys already live on this computer",
    });
    expect(await h.manager.rolloutProviderKeys("ghost", ["OPENAI_API_KEY"])).toEqual({ status: "refused", reason: "no joined fleet instance has that id" });
    expect(await h.manager.rolloutProviderKeys("r2", ["OPENAI_API_KEY"])).toEqual({ status: "refused", reason: "box-r2 is not joined" });
    expect(h.sent(CH.fleetProviderKeys)).toEqual([]);
  });

  it("sends only resolved key values once each and reports unset or unknown keys as local failures", async () => {
    const values: Record<string, string> = { OPENAI_API_KEY: "sk-openai-secret", ANTHROPIC_API_KEY: "sk-ant-secret" };
    const h = ladder(
      async (channel) => (channel === CH.fleetProviderKeys ? { status: "accepted", installed: ["OPENAI_API_KEY"], failed: [{ envName: "ANTHROPIC_API_KEY", reason: "no keyring" }] } : null),
      [remote("r1")],
      (envName) => {
        if (envName === "NOT_A_PROVIDER") throw new Error(`unknown provider variable: ${envName}`);
        return values[envName] ?? null;
      },
    );
    const outcome = await h.manager.rolloutProviderKeys("r1", ["OPENAI_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "NOT_A_PROVIDER"]);
    expect(outcome).toEqual({
      status: "accepted",
      installed: ["OPENAI_API_KEY"],
      failed: [
        { envName: "GEMINI_API_KEY", reason: "not set on this computer" },
        { envName: "NOT_A_PROVIDER", reason: "unknown provider variable: NOT_A_PROVIDER" },
        { envName: "ANTHROPIC_API_KEY", reason: "no keyring" },
      ],
    });
    expect(h.sent(CH.fleetProviderKeys)).toEqual([
      {
        id: "r1",
        args: [
          {
            requester: { instanceId: "dispatcher", label: "desk", kind: "user", sourceTabId: null },
            keys: [
              { envName: "OPENAI_API_KEY", value: "sk-openai-secret" },
              { envName: "ANTHROPIC_API_KEY", value: "sk-ant-secret" },
            ],
          },
        ],
      },
    ]);
  });

  it("refuses a rollout when no chosen key is set here, and maps an older member's unknown channel to update text", async () => {
    const unset = ladder(async () => ({ status: "accepted", installed: [], failed: [] }));
    expect(await unset.manager.rolloutProviderKeys("r1", ["OPENAI_API_KEY"])).toEqual({
      status: "refused",
      reason: "none of the chosen keys is set on this computer",
    });
    expect(unset.sent(CH.fleetProviderKeys)).toEqual([]);

    const older = ladder(
      async (channel) => {
        if (channel === CH.fleetProviderKeys) throw new Error("unknown channel fleet:providerKeys");
        return null;
      },
      [remote("r1")],
      () => "sk-openai-secret",
    );
    const outcome = await older.manager.rolloutProviderKeys("r1", ["OPENAI_API_KEY"]);
    expect(outcome).toEqual({ status: "refused", reason: "box-r1 runs an omp-ui without Provider key rollout; update omp-ui there" });
    expect(JSON.stringify(outcome)).not.toContain("sk-openai-secret");
  });

  it("turns a silent member into a rollout refusal after the 45 s bound", async () => {
    vi.useFakeTimers();
    try {
      const h = ladder((channel) => (channel === CH.fleetProviderKeys ? new Promise(() => {}) : Promise.resolve(null)), [remote("r1")], () => "sk-x");
      const pending = h.manager.rolloutProviderKeys("r1", ["OPENAI_API_KEY"]);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(await pending).toEqual({ status: "refused", reason: "On box-r1: no answer within 45 s" });
    } finally {
      vi.useRealTimers();
    }
  });

  describe("Project copy (issue #992)", () => {
    const env = { path: ".env", data: "QT0x", executable: false };
    const copyRead = (remoteKind: "https" | "ssh" | "none") => async () => ({
      preview: { repositoryUrl: remoteKind === "none" ? null : "https://github.com/acme/app", remote: remoteKind, files: [], skipped: [] },
      files: [env],
      failed: [{ path: "gone.txt", reason: "no longer eligible to copy" }],
    });

    it("clones over https, then writes the picked files into the checkout the member answered", async () => {
      const h = ladder(
        async (channel) =>
          channel === CH.fleetProjectManage
            ? { status: "accepted", path: "/srv/app", headCommit: "abc" }
            : { status: "accepted", written: [".env"], failed: [] },
        [remote("r1")],
        undefined,
        copyRead("https"),
      );
      expect(await h.manager.copyProject("r1", "/work/app", [".env", "gone.txt"])).toEqual({
        status: "copied",
        path: "/srv/app",
        headCommit: "abc",
        filesWritten: [".env"],
        filesFailed: [{ path: "gone.txt", reason: "no longer eligible to copy" }],
      });
      expect(h.sent(CH.fleetProjectManage)[0]!.args).toEqual([
        expect.objectContaining({ verb: "clone", repositoryUrl: "https://github.com/acme/app", requester: expect.objectContaining({ kind: "user" }) }),
      ]);
      expect(h.sent(CH.fleetProjectFiles)[0]!.args).toEqual([expect.objectContaining({ path: "/srv/app", files: [env] })]);
    });

    it("points a failed clone of an SSH remote at agent provisioning and sends no files", async () => {
      const h = ladder(
        async () => ({ status: "refused", reason: "git clone failed: fatal: could not read Username" }),
        [remote("r1")],
        undefined,
        copyRead("ssh"),
      );
      const outcome = await h.manager.copyProject("r1", "/work/app", [".env"]);
      expect(outcome).toEqual({ status: "refused", reason: expect.stringContaining("reachable only over SSH, ask an agent to provision box-r1 over its own ssh") });
      expect(h.sent(CH.fleetProjectFiles)).toEqual([]);
    });

    it("refuses a checkout with no web remote before contacting the member", async () => {
      const h = ladder(async () => null, [remote("r1")], undefined, copyRead("none"));
      expect((await h.manager.copyProject("r1", "/work/app", [])).status).toBe("refused");
      expect(h.sent(CH.fleetProjectManage)).toEqual([]);
    });

    it("keeps the registered clone and reports every file failed when the member predates the file channel", async () => {
      const h = ladder(
        async (channel) => {
          if (channel === CH.fleetProjectManage) return { status: "accepted", path: "/srv/app", headCommit: null };
          throw new Error("unknown channel fleet:projectFiles");
        },
        [remote("r1")],
        undefined,
        copyRead("https"),
      );
      expect(await h.manager.copyProject("r1", "/work/app", [".env"])).toMatchObject({
        status: "copied",
        path: "/srv/app",
        filesWritten: [],
        filesFailed: expect.arrayContaining([{ path: ".env", reason: "box-r1 runs an omp-ui without Project copy; update omp-ui there" }]),
      });
    });
  });
});

describe("FleetHostManager member address (issue #904)", () => {
  it("probes each joined member's join host once per window and never this computer or an unjoined member", async () => {
    const { user: _user, projectRoots: _roots, os: _os, packageManagers: _managers, ...older } = report([]);
    const probeSsh = vi.fn<(host: string) => Promise<boolean>>(async () => false);
    const manager = new FleetHostManager({
      localReport: async () => report([project()]),
      remotes: () => [remote("r1", { url: "http://[fd00::7]:4677" }), remote("r2", { status: "unreachable" })],
      request: async (_id, channel) => (channel === CH.fleetHostReport ? older : null),
      preferences: () => ({}),
      requesterBase: () => ({ instanceId: "dispatcher", label: "desk" }),
      probeSsh,
      providerKeyValue: () => null,
      readProjectCopy: async () => {
        throw new Error("not wired in this fixture");
      },
      now: () => NOW,
      uuid: () => "u",
    });
    await manager.machines();
    const machines = await manager.machines();
    expect(probeSsh.mock.calls).toEqual([["fd00::7"]]);
    const r1 = machines.find((m) => m.key === "r1")!;
    expect(r1).toMatchObject({ status: "ready", address: "fd00::7", sshReachable: false });
    expect(r1.report).toMatchObject({ user: null, projectRoots: null, os: null, packageManagers: null });
    expect(machines.find((m) => m.key === "r2")).toMatchObject({ address: "r2", sshReachable: null });
    expect(machines.find((m) => m.key === LOCAL_MACHINE_KEY)).toMatchObject({ address: null, sshReachable: null });
  });
});

describe("FleetHostManager fleet maintenance (fleet remote version update)", () => {
  const USER = { instanceId: "dispatcher", label: "desk", kind: "user", sourceTabId: null };
  const AGENT = { instanceId: "dispatcher", label: "desk", kind: "agent", sourceTabId: "tab-1" };
  const LOCAL_REFUSAL = "this computer updates itself from Settings → Updates";
  const stageOmp = { target: "omp" as const, action: "stage" as const, version: null, allowLiveSessions: false };

  function updater(
    answer: (channel: string, args: unknown[]) => Promise<unknown>,
    remotes = [remote("r1")],
    hostReport = report([project({ path: "/srv/app" })]),
  ) {
    const request = vi.fn(async (_id: string, channel: string, args: unknown[]) => {
      if (channel === CH.fleetHostReport) return hostReport;
      return answer(channel, args);
    });
    const manager = new FleetHostManager({
      localReport: async () => report([project()]),
      remotes: () => remotes,
      request,
      preferences: () => ({}),
      requesterBase: () => ({ instanceId: "dispatcher", label: "desk" }),
      probeSsh: async () => true,
      providerKeyValue: () => null,
      readProjectCopy: async () => {
        throw new Error("not wired in this fixture");
      },
      now: () => NOW,
      uuid: () => "u",
    });
    const sent = (channel: string) => request.mock.calls.filter(([, ch]) => ch === channel).map(([id, , args]) => ({ id, args }));
    return { manager, request, sent };
  }

  it("refuses an update on this computer, an unknown member, and an unjoined one without sending", async () => {
    const h = updater(async () => ({ status: "accepted", jobId: "j1" }));
    expect(await h.manager.updateMachine(LOCAL_MACHINE_KEY, stageOmp)).toEqual({ status: "refused", reason: LOCAL_REFUSAL });
    expect(await h.manager.updateMachine("ghost", stageOmp)).toEqual({
      status: "refused",
      reason: "no joined fleet instance has that id",
    });
    const unjoined = updater(async () => ({ status: "accepted", jobId: "j1" }), [remote("r1", { status: "unreachable" })]);
    expect(await unjoined.manager.updateMachine("r1", stageOmp)).toEqual({ status: "refused", reason: "box-r1 is not joined" });
    expect(h.sent(CH.fleetUpdateMember)).toEqual([]);
    expect(unjoined.sent(CH.fleetUpdateMember)).toEqual([]);
  });

  it("sends user and agent-attributed updates to the member and records the started job for the chip", async () => {
    const h = updater(async (channel) => (channel === CH.fleetUpdateMember ? { status: "accepted", jobId: "job-1" } : null));
    expect(await h.manager.updateMachine("r1", stageOmp)).toEqual({ status: "accepted", jobId: "job-1" });
    expect(await h.manager.updateMachine("r1", stageOmp, { kind: "agent", sourceTabId: "tab-1" })).toEqual({ status: "accepted", jobId: "job-1" });
    expect(h.sent(CH.fleetUpdateMember)).toEqual([
      { id: "r1", args: [{ ...stageOmp, requester: USER }] },
      { id: "r1", args: [{ ...stageOmp, requester: AGENT }] },
    ]);
  });

  it("maps an older member's unknown channel to fleet-update update text", async () => {
    const older = updater(
      async (channel) => {
        throw new Error(`unknown channel ${channel}`);
      },
      [remote("r1")],
    );
    expect(await older.manager.updateMachine("r1", stageOmp)).toEqual({
      status: "refused",
      reason: "box-r1 runs an omp-ui without fleet updates; update omp-ui there",
    });
    expect(JSON.stringify(await older.manager.updateMachine("r1", stageOmp))).not.toContain("unknown channel");
  });

  it("polls a recorded job from machines() with waitMs 0 and merges the running chip", async () => {
    const h = updater(
      async (channel) =>
        channel === CH.fleetUpdateMember
          ? { status: "accepted", jobId: "job-1" }
          : { status: "accepted", jobId: "job-1", state: "running", progress: { percent: 40, phase: "downloading" }, detail: null, elapsedMs: 800 },
    );
    await h.manager.updateMachine("r1", stageOmp);
    const r1 = (await h.manager.machines()).find((m) => m.key === "r1")!;
    expect(h.sent(CH.fleetUpdatePoll)).toEqual([{ id: "r1", args: [{ requester: USER, jobId: "job-1", waitMs: 0 }] }]);
    expect(r1.maintenance).toEqual({ jobId: "job-1", target: "omp", state: "running", progress: 40, detail: null, at: NOW });
  });

  it("shows a finished job for exactly one extra machines() poll, then stops polling it", async () => {
    let state = "running";
    const h = updater(
      async (channel) =>
        channel === CH.fleetUpdateMember
          ? { status: "accepted", jobId: "job-1" }
          : { status: "accepted", jobId: "job-1", state, progress: null, detail: state === "running" ? null : "omp 18.12.0 → 18.13.1", elapsedMs: 1 },
    );
    await h.manager.updateMachine("r1", stageOmp);
    expect((await h.manager.machines()).find((m) => m.key === "r1")!.maintenance).toMatchObject({ state: "running" });
    state = "succeeded";
    expect((await h.manager.machines()).find((m) => m.key === "r1")!.maintenance).toMatchObject({
      state: "succeeded",
      detail: "omp 18.12.0 → 18.13.1",
    });
    expect((await h.manager.machines()).find((m) => m.key === "r1")!.maintenance).toMatchObject({ state: "succeeded" });
    const settled = await h.manager.machines();
    expect(settled.find((m) => m.key === "r1")!.maintenance).toBeNull();
    expect(h.sent(CH.fleetUpdatePoll)).toHaveLength(3);
    expect(settled.find((m) => m.key === LOCAL_MACHINE_KEY)!.maintenance).toBeNull();
  });

  it("drops the chip silently when the member refuses or loses the poll", async () => {
    let fail = false;
    const h = updater(
      async (channel) => {
        if (channel === CH.fleetUpdateMember) return { status: "accepted", jobId: "job-1" };
        if (fail) throw new Error("remote connection lost");
        return { status: "accepted", jobId: "job-1", state: "running", progress: null, detail: null, elapsedMs: 1 };
      },
    );
    await h.manager.updateMachine("r1", stageOmp);
    expect((await h.manager.machines()).find((m) => m.key === "r1")!.maintenance).toMatchObject({ state: "running" });
    fail = true;
    expect((await h.manager.machines()).find((m) => m.key === "r1")!.maintenance).toBeNull();
    await h.manager.machines();
    expect(h.sent(CH.fleetUpdatePoll)).toHaveLength(2);
  });

  it("drops the chip silently when the poll wedges past its 40 s bound", async () => {
    vi.useFakeTimers();
    try {
      const h = updater(
        async (channel) => {
          if (channel === CH.fleetUpdateMember) return { status: "accepted", jobId: "job-1" };
          if (channel === CH.fleetUpdatePoll) return new Promise(() => {});
          return null;
        },
      );
      await h.manager.updateMachine("r1", stageOmp);
      const pending = h.manager.machines();
      await vi.advanceTimersByTimeAsync(39_000);
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await pending).find((m) => m.key === "r1")!.maintenance).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("normalizes an older member report's missing update facts instead of leaking undefined", async () => {
    const {
      ompVersion: _ompVersion,
      ompPath: _ompPath,
      ompPinned: _ompPinned,
      ompBelowMinimum: _ompBelowMinimum,
      packageFormat: _packageFormat,
      appLatestVersion: _appLatestVersion,
      appUpdateStaged: _appUpdateStaged,
      modelFavorites: _modelFavorites,
      ...older
    } = report([]);
    const h = updater(async () => null, [remote("r1")], older as FleetHostReport);
    const r1 = (await h.manager.machines()).find((m) => m.key === "r1")!;
    expect(r1.status).toBe("ready");
    expect(r1.report).toMatchObject({
      ompVersion: null,
      ompPath: null,
      ompPinned: false,
      ompBelowMinimum: false,
      packageFormat: null,
      appLatestVersion: null,
      appUpdateStaged: false,
      modelFavorites: null,
    });
  });

  it("refuses the agent's update on this computer without contacting anyone", async () => {
    const h = updater(async () => ({ status: "accepted", jobId: "j1" }));
    expect(await h.manager.update("tab-1", { machine: "this computer", target: "omp", action: "update", version: null })).toEqual({
      kind: "refused",
      reason: LOCAL_REFUSAL,
    });
    expect(h.sent(CH.fleetUpdateMember)).toEqual([]);
    expect(h.sent(CH.fleetUpdatePoll)).toEqual([]);
  });

  it("starts a job for the agent and answers started; a second call while running polls instead", async () => {
    let polls = 0;
    const h = updater(
      async (channel) =>
        channel === CH.fleetUpdateMember
          ? { status: "accepted", jobId: "job-1" }
          : { status: "accepted", jobId: "job-1", state: "running", progress: { percent: 40, phase: "downloading" }, detail: null, elapsedMs: ++polls },
    );
    const args = { machine: "box-r1", target: "omp" as const, action: "update" as const, version: null };
    expect(await h.manager.update("tab-1", args)).toEqual({ kind: "started", jobId: "job-1" });
    expect(h.sent(CH.fleetUpdateMember)).toEqual([{ id: "r1", args: [{ target: "omp", action: "stage", version: null, allowLiveSessions: false, requester: AGENT }] }]);
    expect(await h.manager.update("tab-1", args)).toEqual({
      kind: "poll",
      state: "running",
      progress: { percent: 40, phase: "downloading" },
      detail: null,
    });
    expect(h.sent(CH.fleetUpdateMember)).toHaveLength(1);
    const agentPolls = h.sent(CH.fleetUpdatePoll);
    expect(agentPolls).toHaveLength(2);
    expect(agentPolls[1]).toEqual({ id: "r1", args: [{ requester: AGENT, jobId: "job-1", waitMs: 0 }] });
  });

  it("answers a finished job with its final detail and lets a later call start fresh", async () => {
    let state = "running";
    const h = updater(
      async (channel) =>
        channel === CH.fleetUpdateMember
          ? { status: "accepted", jobId: "job-1" }
          : { status: "accepted", jobId: "job-1", state, progress: null, detail: state === "running" ? null : "omp 18.12.0 → 18.13.1 at ~/.local/bin/omp", elapsedMs: 1 },
    );
    const args = { machine: "box-r1", target: "omp" as const, action: "update" as const, version: null };
    await h.manager.update("tab-1", args);
    state = "succeeded";
    expect(await h.manager.update("tab-1", args)).toEqual({
      kind: "poll",
      state: "succeeded",
      progress: null,
      detail: "omp 18.12.0 → 18.13.1 at ~/.local/bin/omp",
    });
    expect(await h.manager.update("tab-1", args)).toEqual({ kind: "started", jobId: "job-1" });
    expect(h.sent(CH.fleetUpdateMember)).toHaveLength(2);
  });

  it("answers a fresh check with the member's check and an app apply with its detail", async () => {
    const check = { target: "app", currentVersion: "1.0.0", latestVersion: "1.1.0", format: "appimage", staged: false, installOnQuit: false, liveSessions: 0 };
    const h = updater(async (channel) => (channel === CH.fleetUpdateMember ? { status: "accepted", check } : null));
    expect(await h.manager.update("tab-1", { machine: "box-r1", target: "app", action: "check", version: null })).toEqual({ kind: "check", check });
    expect(h.sent(CH.fleetUpdateMember)).toEqual([
      { id: "r1", args: [{ target: "app", action: "check", version: null, allowLiveSessions: false, requester: AGENT }] },
    ]);
    const h2 = updater(async (channel) => (channel === CH.fleetUpdateMember ? { status: "accepted", detail: "update staged; installs when I quit" } : null));
    expect(await h2.manager.update("tab-1", { machine: "box-r1", target: "app", action: "apply", version: null })).toEqual({
      kind: "applied",
      detail: "update staged; installs when I quit",
    });
  });

  it("passes a member refusal through as the agent's refused answer", async () => {
    const h = updater(async () => ({ status: "refused", reason: "omp is pinned by OMP_UI_OMP_PATH on this machine; install into the managed path or clear the pin" }));
    expect(await h.manager.update("tab-1", { machine: "box-r1", target: "omp", action: "update", version: null })).toEqual({
      kind: "refused",
      reason: "On box-r1: omp is pinned by OMP_UI_OMP_PATH on this machine; install into the managed path or clear the pin",
    });
  });

  it("never prefixes the older-peer unknown-channel rewrite twice (#1398)", async () => {
    const h = updater(async () => ({ status: "refused", reason: "unknown channel fleet:updateMember" }));
    expect(await h.manager.update("tab-1", { machine: "box-r1", target: "omp", action: "update", version: null })).toEqual({
      kind: "refused",
      reason: "box-r1 runs an omp-ui without fleet updates; update omp-ui there",
    });
  });
});

describe("FleetHostManager Update all (issue #990)", () => {
  type Member = {
    rung: string;
    packageFormat?: "container" | "appimage";
    gate?: string;
    omp: { installedVersion: string | null; latestVersion: string | null; updateAvailable: boolean; pinned?: boolean };
    ompJob?: { state: string; detail: string };
    app: { currentVersion: string; latestVersion: string | null; staged: boolean; installOnQuit?: boolean };
    appJob?: { state: string; detail: string };
    appStageRefusal?: string;
  };

  function fleet(members: Record<string, Member>) {
    const { promise: gatePoll, resolve: finishPoll } = Promise.withResolvers<void>();
    let hold = false;
    const request = vi.fn(async (id: string, channel: string, args: unknown[]): Promise<unknown> => {
      const m = members[id]!;
      if (channel === CH.fleetHostReport) return { ...report([project()]), ...(m.packageFormat !== undefined ? { packageFormat: m.packageFormat } : {}) };
      if (channel === CH.fleetGrantRung) return { rung: m.rung, ceiling: "full", execEnabled: true };
      const req = args[0] as { target: "omp" | "app"; action: string; allowLiveSessions?: boolean; jobId?: string };
      if (channel === CH.fleetUpdatePoll) {
        if (hold) await gatePoll;
        const job = req.jobId === `${id}-omp` ? m.ompJob! : m.appJob!;
        return { status: "accepted", jobId: req.jobId, state: job.state, progress: null, detail: job.detail, elapsedMs: 1 };
      }
      if (channel !== CH.fleetUpdateMember) return null;
      if (m.gate !== undefined) return { status: "refused", reason: m.gate };
      if (req.action === "check") {
        return req.target === "omp"
          ? { status: "accepted", check: { target: "omp", installPath: "/x/omp", belowMinimum: false, pinned: false, ...m.omp } }
          : { status: "accepted", check: { target: "app", format: "appimage", installOnQuit: false, liveSessions: 2, ...m.app } };
      }
      if (req.action === "stage") {
        if (req.target === "app" && m.appStageRefusal !== undefined) return { status: "refused", reason: m.appStageRefusal };
        return { status: "accepted", jobId: `${id}-${req.target}` };
      }
      return { status: "accepted", detail: "arm-on-quit" };
    });
    const manager = new FleetHostManager({
      localReport: async () => report([project()]),
      remotes: () => Object.keys(members).map((id) => remote(id)),
      request,
      preferences: () => ({}),
      requesterBase: () => ({ instanceId: "dispatcher", label: "desk" }),
      probeSsh: async () => true,
      providerKeyValue: () => null,
      readProjectCopy: async () => {
        throw new Error("not wired in this fixture");
      },
      now: () => NOW,
      uuid: () => "run-1",
    });
    const updates = (id: string) =>
      request.mock.calls
        .filter(([to, ch]) => to === id && ch === CH.fleetUpdateMember)
        .map(([, , args]) => {
          const { target, action, allowLiveSessions } = args[0] as { target: string; action: string; allowLiveSessions: boolean };
          return `${target}/${action}${allowLiveSessions ? "+live" : ""}`;
        });
    const settled = async () => {
      await vi.waitFor(() => expect(manager.updateAllStatus()?.finishedAt).not.toBeNull());
      return manager.updateAllStatus()!;
    };
    return { manager, updates, settled, holdPolls: () => (hold = true), releasePolls: finishPoll };
  }

  const stale = { installedVersion: "18.12.0", latestVersion: "18.14.0", updateAvailable: true };
  const current = { installedVersion: "18.14.0", latestVersion: "18.14.0", updateAvailable: false };

  it("updates omp before staging and arming omp-ui, and skips members without Full control or with the switch off", async () => {
    const h = fleet({
      full: {
        rung: "full",
        omp: stale,
        ompJob: { state: "succeeded", detail: "omp 18.12.0 → 18.14.0 at /x/omp" },
        app: { currentVersion: "1.4.0", latestVersion: null, staged: false },
        appJob: { state: "succeeded", detail: "app staged 1.5.0" },
      },
      dispatchOnly: { rung: "dispatch", omp: stale, app: { currentVersion: "1.4.0", latestVersion: null, staged: false } },
      switchOff: {
        rung: "full",
        gate: "fleet exec is off on this machine (Settings → Remote instances → Fleet access)",
        omp: stale,
        app: { currentVersion: "1.4.0", latestVersion: null, staged: false },
      },
    });
    expect(await h.manager.updateAll()).toMatchObject({ status: "accepted", run: { runId: "run-1", finishedAt: null } });
    const run = await h.settled();
    expect(h.updates("full")).toEqual(["omp/check", "omp/stage", "app/check", "app/stage", "app/apply+live"]);
    expect(h.updates("dispatchOnly")).toEqual([]);
    expect(h.updates("switchOff")).toEqual(["omp/check"]);
    expect(run.members).toEqual([
      {
        machineKey: "full",
        nickname: "box-full",
        state: "done",
        step: null,
        progress: null,
        omp: { kind: "updated", version: "18.14.0", detail: "omp 18.12.0 → 18.14.0 at /x/omp" },
        app: { kind: "updated", version: "1.5.0", detail: "staged; installs at that machine's next quit" },
        reason: null,
      },
      expect.objectContaining({
        machineKey: "dispatchOnly",
        state: "skipped",
        omp: null,
        app: null,
        reason: 'this app holds fleet access "dispatch" there; Update all needs Full control',
      }),
      expect.objectContaining({
        machineKey: "switchOff",
        state: "skipped",
        omp: null,
        app: null,
        reason: "On box-switchOff: fleet exec is off on this machine (Settings → Remote instances → Fleet access)",
      }),
    ]);
  });

  it("reads an up-to-date member as current, never failed, and starts nothing for omp", async () => {
    const h = fleet({
      r1: {
        rung: "full",
        omp: current,
        app: { currentVersion: "1.5.0", latestVersion: null, staged: false },
        appJob: { state: "failed", detail: FLEET_APP_NO_RELEASE_DETAIL },
      },
    });
    await h.manager.updateAll();
    const [member] = (await h.settled()).members;
    expect(h.updates("r1")).toEqual(["omp/check", "app/check", "app/stage"]);
    expect(member).toMatchObject({
      state: "done",
      omp: { kind: "current", version: "18.14.0" },
      app: { kind: "current", version: "1.5.0" },
    });
  });

  it("still stages omp-ui after a failed omp job, and the member reads failed", async () => {
    const h = fleet({
      r1: {
        rung: "full",
        omp: stale,
        ompJob: { state: "failed", detail: "omp --version did not run" },
        app: { currentVersion: "1.4.0", latestVersion: "1.5.0", staged: true },
      },
    });
    await h.manager.updateAll();
    const [member] = (await h.settled()).members;
    expect(h.updates("r1")).toEqual(["omp/check", "omp/stage", "app/check", "app/apply+live"]);
    expect(member).toMatchObject({
      state: "failed",
      omp: { kind: "failed", reason: "omp --version did not run" },
      app: { kind: "updated", version: "1.5.0" },
    });
  });

  it("lists a pinned omp and a package-manager install as skipped steps, not failures", async () => {
    const h = fleet({
      r1: {
        rung: "full",
        omp: { ...stale, pinned: true },
        app: { currentVersion: "1.4.0", latestVersion: null, staged: false },
        appStageRefusal: "this machine installs omp-ui as a deb package; update it with its package manager",
      },
    });
    await h.manager.updateAll();
    const [member] = (await h.settled()).members;
    expect(h.updates("r1")).toEqual(["omp/check", "app/check", "app/stage"]);
    expect(member).toMatchObject({
      state: "done",
      omp: { kind: "skipped", reason: "omp is pinned by OMP_UI_OMP_PATH there" },
      app: { kind: "skipped", reason: "On box-r1: this machine installs omp-ui as a deb package; update it with its package manager" },
    });
  });

  it("refuses a second run while one is in progress, and with no member joined", async () => {
    const h = fleet({
      r1: { rung: "full", omp: stale, ompJob: { state: "succeeded", detail: "ok" }, app: { currentVersion: "1.5.0", latestVersion: "1.5.0", staged: true, installOnQuit: true } },
    });
    h.holdPolls();
    await h.manager.updateAll();
    await vi.waitFor(() => expect(h.manager.updateAllStatus()?.members[0]).toMatchObject({ state: "running", step: "omp" }));
    expect(await h.manager.updateAll()).toEqual({ status: "refused", reason: "an Update all run is already in progress" });
    h.releasePolls();
    await h.settled();
    expect(h.updates("r1")).toEqual(["omp/check", "omp/stage", "app/check"]);
    expect(await fleet({}).manager.updateAll()).toEqual({ status: "refused", reason: "no fleet member is joined" });
  });

  it("skips containerized members before asking them anything (#1372)", async () => {
    const h = fleet({
      box: {
        rung: "full",
        packageFormat: "container",
        omp: { ...current, pinned: true },
        app: { currentVersion: "0.40.0", latestVersion: null, staged: false },
      },
    });
    await h.manager.updateAll();
    const [member] = (await h.settled()).members;
    expect(h.updates("box")).toEqual([]);
    expect(member).toMatchObject({
      machineKey: "box",
      state: "skipped",
      omp: null,
      app: null,
      reason: "runs in a container image; pull and redeploy the image to update it",
    });
  });
});
