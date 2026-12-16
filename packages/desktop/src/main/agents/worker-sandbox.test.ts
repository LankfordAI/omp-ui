import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type * as OS from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { WorkerFiles } from "./worker-files";
import { runApprovedTest } from "./worker-sandbox";

const { spawn, userInfo } = vi.hoisted(() => ({ spawn: vi.fn(), userInfo: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:os", async importOriginal => ({ ...await importOriginal<typeof OS>(), userInfo }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

const approved = { id: "unit", image: `localhost/fixture@sha256:${"a".repeat(64)}`, argv: ["node", "lib/test.js", "--privileged", "$(touch host)"] };
const intent = { kind: "runApprovedTest", testId: "unit" } as const;
const host = { os: "linux", serviceIsRemote: false, security: { rootless: true, seccompEnabled: true },
  cgroupVersion: "v2", cgroupManager: "systemd", cgroupControllers: ["cpu", "memory", "pids"] };
type Call = { command: string; args: string[]; options: { cwd: string; env: NodeJS.ProcessEnv } };

function fixture(mode: "normal" | "missing" | "overflow" | "hang" | "image missing" = "normal", info: unknown = host) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), "sandbox-input-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "lib/test.js"), "input");
  writeFileSync(join(root, ".git"), "gitdir: /pinned");
  writeFileSync(join(root, ".env"), "PRIVATE=private");
  writeFileSync(join(root, "lib/other.js"), "unapproved");
  const files = new WorkerFiles(root, [{ id: "test", path: "lib/test.js" }]);
  files.edit({ kind: "editTrackedText", fileGrantId: "test", expectedHash: files.hashes.test, text: "edited" });
  const controller = new AbortController();
  const calls: Call[] = [];
  const kill = vi.fn();
  const started = Promise.withResolvers<void>();
  const staged: string[] = [];
  userInfo.mockReturnValue({ uid: 1000, homedir: "/home/fixture" });
  spawn.mockImplementation((command: string, args: string[], options: Call["options"]) => {
    calls.push({ command, args, options });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill });
    kill.mockImplementation(() => child.emit("close", null));
    queueMicrotask(() => {
      if (mode === "missing") return child.emit("error", new Error("ENOENT"));
      if (args.includes("info")) child.stdout.write(JSON.stringify({ host: info }));
      if (args.includes("run")) {
        const source = join(options.cwd, "source");
        for (const file of readdirSync(source, { recursive: true, withFileTypes: true })) {
          if (file.isFile()) staged.push(`${file.name}:${readFileSync(join(file.parentPath, file.name), "utf8")}`);
        }
        started.resolve();
        if (mode === "hang") return;
        if (mode === "overflow") {
          child.stdout.write(Buffer.alloc(16_384));
          child.stderr.write("x");
          return;
        }
        if (mode === "image missing") {
          child.stderr.write("private Podman diagnostics");
          return child.emit("close", 125);
        }
        child.stdout.write("failure");
        child.stderr.write(" details");
        return child.emit("close", 1);
      }
      child.emit("close", 0);
    });
    return child;
  });
  return { files, controller, calls, kill, started: started.promise, staged, root };
}

describe.skipIf(process.platform !== "linux")("worker Podman boundary", () => {
  it("runs exactly the approved argv with no host checkout, credentials, ambient hooks or model overrides", async () => {
    const { files, controller, calls, staged, root } = fixture();
    const request = { ...intent, argv: ["evil"], path: root, image: "other" };
    expect(await runApprovedTest(files, [approved], request, controller.signal)).toBe("exit 1\nfailure details");
    expect(staged).toEqual(["test.js:edited"]);
    const { args, options } = calls.find(c => c.args.includes("run"))!;
    const { cwd, env } = options;
    expect(calls.every(c => c.command === "/usr/bin/podman" && c.args.includes("--remote=false"))).toBe(true);
    expect(env).toEqual({ PATH: "/usr/bin:/bin", HOME: cwd, CONTAINERS_CONF: join(cwd, ".config/containers/containers.conf"),
      XDG_RUNTIME_DIR: "/run/user/1000", XDG_DATA_HOME: "/home/fixture/.local/share" });
    expect(args).toEqual(expect.arrayContaining([`--hooks-dir=${cwd}/hooks`, "--network=none", "--pull=never", "--userns=nomap",
      "--user=65534:65534", "--read-only", "--read-only-tmpfs=false", "--image-volume=ignore", "--no-healthcheck",
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory=512m", "--cpus=1", "--pids-limit=128", "--timeout=60",
      "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777", "--log-driver=none", "--unsetenv-all",
      `--entrypoint=${JSON.stringify(approved.argv)}`, approved.image]));
    expect(args.filter(arg => /^--(?:mount|volume)=/.test(arg))).toEqual([`--volume=${cwd}/source:/src:ro,Z,noexec,nosuid,nodev`]);
    expect(args).not.toContain("--privileged");
    expect(args.join(" ")).not.toContain(root);
    expect(existsSync(cwd)).toBe(false);
  });

  it("refuses ungranted or ambiguous tests, root and image references that could resolve dynamically", async () => {
    const { files, controller } = fixture();
    for (const tests of [[], [approved, approved], [{ ...approved, id: "another" }], [{ ...approved, argv: [] }],
      ...["node", "localhost/test:latest", "--privileged", `dir:/fixture@sha256:${"a".repeat(64)}`].map(image => [{ ...approved, image }])]) {
      await expect(runApprovedTest(files, tests, intent, controller.signal)).rejects.toThrow();
    }
    userInfo.mockReturnValue({ uid: 0 });
    await expect(runApprovedTest(files, [approved], intent, controller.signal)).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([{ security: { rootless: false, seccompEnabled: true } }, { serviceIsRemote: true }, { cgroupVersion: "v1" },
    { cgroupControllers: ["memory", "pids"] }, { cgroupManager: "cgroupfs" }])("fails closed for %j", async override => {
    const { files, controller, calls } = fixture("normal", { ...host, ...override });
    await expect(runApprovedTest(files, [approved], intent, controller.signal)).rejects.toThrow(/unavailable/);
    expect(calls.some(c => c.args.includes("run"))).toBe(false);
    expect(existsSync(calls[0].options.cwd)).toBe(false);
  });

  it("does not start a test if revoked during the Podman probe", async () => {
    const { files, controller, calls } = fixture();
    await expect(runApprovedTest(files, [approved], intent, controller.signal, () => !calls.length)).rejects.toThrow();
    expect(calls.some(c => c.args.includes("run"))).toBe(false);
    expect(existsSync(calls[0].options.cwd)).toBe(false);
  });

  it.each(["missing", "image missing", "overflow"] as const)("does not fall back or leak diagnostics on %s", async mode => {
    const { files, controller, calls, kill } = fixture(mode);
    await expect(runApprovedTest(files, [approved], intent, controller.signal)).rejects.toThrow(/^Worker sandbox unavailable$/);
    if (mode === "overflow") expect(kill).toHaveBeenCalledWith("SIGKILL");
    expect(calls.every(c => c.command === "/usr/bin/podman")).toBe(true);
    expect(existsSync(calls[0].options.cwd)).toBe(false);
  });

  it.each(["deadline", "revoke"])("kills the child and force-removes just its named container on %s", async cause => {
    vi.useFakeTimers();
    const { files, controller, calls, kill, started } = fixture("hang");
    const pending = runApprovedTest(files, [approved], intent, controller.signal);
    await started;
    if (cause === "revoke") controller.abort();
    else vi.advanceTimersByTime(65_000);
    await expect(pending).rejects.toThrow();
    expect(kill).toHaveBeenCalledWith("SIGKILL");
    const name = calls.find(c => c.args.includes("run"))!.args.find(a => a.startsWith("--name="))!.slice(7);
    expect(calls.at(-1)!.args).toEqual(expect.arrayContaining(["rm", "--force", "--time=0", name]));
    expect(existsSync(calls[0].options.cwd)).toBe(false);
  });
});
