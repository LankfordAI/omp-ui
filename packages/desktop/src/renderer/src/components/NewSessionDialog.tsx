import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  FLEET_BATCH_MAX,
  FLEET_PROMPT_MAX,
  FLEET_REQUIRES_MAX,
  FLEET_TITLE_MAX,
  LOCAL_MACHINE_KEY,
  matchesFleetRequirement,
  parseFleetRequires,
  type FleetDispatchOutcome,
  type FleetDispatchRequest,
  type FleetHostProject,
  type FleetMachine,
  type FleetTargetPick,
} from "@omp-ui/core/fleet";
import type { FleetSyncBaseMode } from "@omp-ui/core/fleet-git-sync";
import type { ApprovalMode } from "@omp-ui/core/types";
import { mintBranchName, nextMintedWorktreeBranch, worktreeBranchPrefix } from "@omp-ui/core/worktree-branch";
import { backend } from "../backend";
import { formatHotkey, matchesHotkey } from "../lib/hotkeys";
import { useKeybinding } from "../lib/keybindings";
import { useLoad } from "../lib/load";
import { projectKey } from "../lib/project-key";
import { useRemoteSurface } from "../lib/responsive";
import { checkoutOccupant, effectiveWorkspacePolicy, useStore } from "../store";
import { Button, ChoiceCapsule, ConfirmDialog, IconButton, IconPlus, Switch } from "./ui";
import { WorktreeBranchFields } from "./WorktreeBranchFields";

/**
 * The one New session dialog (issue #900), replacing the separate worktree
 * dialog and fleet dispatch dialog. The Where capsule picks the face: "here"
 * launches through launchSession — optionally in a fresh worktree, with an
 * optional title and first prompt riding the spawn render-side as a seed —
 * while "fleet" ports FleetDispatchDialog's fields verbatim and builds a
 * FleetDispatchRequest for main's SessionScheduler (ADR-0061 provenance stays
 * on dispatches; the local seed is not staged through it). An empty prompt is
 * legal locally (an idle session) and illegal on the fleet. Start in
 * background (`mod+alt+enter` unless rebound, issues #982/#998) launches "here" without leaving
 * the focused tab and keeps the dialog open, cleared, for the next ask.
 */

const FIELD =
  "mt-1.5 w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-ink-mid";
const LABEL = "block text-xs text-ink-faint";
const HINT = "mt-1.5 text-xs leading-snug text-ink-faint";

/** One registered project on one ready machine: a possible reference target. */
interface ProjectOption {
  /** `machineKey` NUL `path` — unique across the fleet, never shown. */
  id: string;
  machine: FleetMachine;
  project: FleetHostProject;
  /** True when the remote machine lacks a matching checkout and will use an ephemeral workspace. */
  ephemeral?: boolean;
}
/** One registry project on the "here" face: this app's own or a joined instance's. */
interface HereOption {
  /** `machineKey` NUL `path` — same encoding as the fleet face, never shown. */
  id: string;
  /** The owning instance; null = this host. */
  instanceId: string | null;
  projectCwd: string;
  label: string;
  /** Full path shown as the option's tooltip. */
  title?: string;
  /** The owning project's web-remote key (issue #903); null = no web remote. */
  repositoryKey: string | null;
  /** True when the joined remote peer lacks a checkout and will stage a disposable ephemeral workspace. */
  ephemeral?: boolean;
  /** Local source checkout path used for ephemeral workspace staging. */
  localSourceCwd?: string;
}

/** One repository on the "here" face: every registered host that has it (issue #903). */
interface HereGroup {
  /** The repository key, or the first pair's id when the project has none. */
  id: string;
  repositoryKey: string | null;
  label: string;
  pairs: HereOption[];
}

export function NewSessionDialog() {
  const backgroundChord = useKeybinding("sendInBackground");
  const seed = useStore((s) => s.newSessionDialog);
  const closeNewSessionDialog = useStore((s) => s.closeNewSessionDialog);
  const launchSession = useStore((s) => s.launchSession);
  const startSwarm = useStore((s) => s.startSwarm);
  const dispatchFleet = useStore((s) => s.dispatchFleet);
  const openFleet = useStore((s) => s.openFleet);
  const focused = useStore((s) => s.tabs.find((tab) => tab.tabId === s.activeTabId) ?? null);
  const state = useStore((s) => s.state);
  const branches = useStore((s) => s.branches);
  const refreshBranches = useStore((s) => s.refreshBranches);

  // The Where capsule needs at least one other instance to offer the fleet
  // face: without a joined machine the dialog is local-only.
  const joined = useMemo(
    () => (state?.remoteInstances ?? []).filter((instance) => instance.status !== "self"),
    [state],
  );
  const [where, setWhere] = useState<"here" | "fleet">(() => seed?.where ?? "here");
  const face: "here" | "fleet" = joined.length > 0 ? where : "here";

  // Load fleet machines whenever any remote instance is present so both the
  // "here" face (local isGitRepo + peer configuredProviders) and the "fleet"
  // face can surface ephemeral workspace options and API-key forwarding hints.
  const readMachines = useCallback(
    () => (typeof backend.fleetMachines === "function" ? backend.fleetMachines() : Promise.resolve([])),
    [],
  );
  const { load } = useLoad(joined.length > 0 ? readMachines : null);
  const machines = load.status === "loaded" ? load.value : null;

  const options = useMemo(() => {
    const out: ProjectOption[] = [];
    for (const machine of machines ?? []) {
      if (machine.status !== "ready" || machine.report === null) continue;
      for (const project of machine.report.projects) {
        out.push({ id: `${machine.key}\u0000${project.path}`, machine, project });
      }
    }
    return out;
  }, [machines]);
  /** Options grouped by repository key, in first-seen order; null = no web remote. */
  const grouped = useMemo(() => {
    const groups = new Map<string | null, ProjectOption[]>();
    for (const option of options) {
      const list = groups.get(option.project.repositoryKey);
      if (list === undefined) groups.set(option.project.repositoryKey, [option]);
      else list.push(option);
    }
    return [...groups];
  }, [options]);

  const hereOptions = useMemo(() => {
    const out: HereOption[] = [];
    for (const group of state?.projects ?? []) {
      out.push({
        id: `${LOCAL_MACHINE_KEY}\u0000${group.project.path}`,
        instanceId: null,
        projectCwd: group.project.path,
        label: group.project.name,
        repositoryKey: group.project.repositoryKey,
      });
    }
    for (const instance of joined) {
      for (const group of instance.projects) {
        out.push({
          id: `${instance.id}\u0000${group.project.path}`,
          instanceId: instance.id,
          projectCwd: group.project.path,
          label: group.project.name,
          title: group.project.path,
          repositoryKey: group.project.repositoryKey,
        });
      }
    }
    return out;
  }, [state, joined]);

  const localMachine = useMemo(
    () => (machines ?? []).find((m) => m.key === LOCAL_MACHINE_KEY) ?? null,
    [machines],
  );

  /**
   * The here face's repositories (issue #903): hereOptions merged by
   * repository key, so one checkout of a repo on several machines is ONE
   * project entry. Keyless projects each form their own group — matched by
   * path across the registered hosts, since null never groups them.
   * For every group with a local git checkout, append every joined remote
   * member without a checkout as a disposable ephemeral workspace option.
   */
  const hereGroups = useMemo(() => {
    const byKey = new Map<string | null, HereOption[]>();
    for (const option of hereOptions) {
      const list = byKey.get(option.repositoryKey);
      if (list === undefined) byKey.set(option.repositoryKey, [option]);
      else list.push(option);
    }
    const rawGroups: HereGroup[] = [];
    for (const [key, pairs] of byKey) {
      if (key === null) {
        const byPath = new Map<string, HereOption[]>();
        for (const pair of pairs) {
          const list = byPath.get(pair.projectCwd);
          if (list === undefined) byPath.set(pair.projectCwd, [pair]);
          else list.push(pair);
        }
        for (const pathPairs of byPath.values()) {
          rawGroups.push({ id: pathPairs[0]!.id, repositoryKey: null, label: pathPairs[0]!.label, pairs: pathPairs });
        }
      } else {
        rawGroups.push({ id: key, repositoryKey: key, label: pairs[0]!.label, pairs });
      }
    }
    const joinedReady = joined.filter((instance) => instance.status === "joined");
    return rawGroups.map((group) => {
      const localPair = group.pairs.find((p) => p.instanceId === null);
      if (localPair === undefined || joinedReady.length === 0) return group;
      const localBranchInfo = branches[projectKey(null, localPair.projectCwd)];
      const localHostProject = localMachine?.report?.projects.find((p) => p.path === localPair.projectCwd);
      const knownNotGit =
        localBranchInfo?.repoRoot === null || localHostProject?.isGitRepo === false;
      if (knownNotGit) return group;
      const existingInstances = new Set(
        group.pairs.map((p) => p.instanceId).filter((id): id is string => id !== null),
      );
      const ephemeralPairs: HereOption[] = [];
      for (const instance of joinedReady) {
        if (existingInstances.has(instance.id)) continue;
        ephemeralPairs.push({
          id: `${instance.id}\u0000ephemeral\u0000${localPair.projectCwd}`,
          instanceId: instance.id,
          projectCwd: localPair.projectCwd,
          localSourceCwd: localPair.projectCwd,
          label: localPair.label,
          title: "Starts in a disposable ephemeral workspace synced from this computer",
          repositoryKey: localPair.repositoryKey,
          ephemeral: true,
        });
      }
      if (ephemeralPairs.length === 0) return group;
      return { ...group, pairs: [...group.pairs, ...ephemeralPairs] };
    });
  }, [hereOptions, joined, branches, localMachine]);

  /** The repository-grouped shape of `hereGroups` for the project select's optgroups. */
  const hereRepositories = useMemo(() => {
    const groups = new Map<string | null, HereGroup[]>();
    for (const group of hereGroups) {
      const list = groups.get(group.repositoryKey);
      if (list === undefined) groups.set(group.repositoryKey, [group]);
      else list.push(group);
    }
    return [...groups];
  }, [hereGroups]);

  const [pickedId, setPickedId] = useState<string | null>(null);
  /** The here face's picked repository (issue #903); pairs ride `pickedId`. */
  const [pickedRepoId, setPickedRepoId] = useState<string | null>(null);
  const focusedId = focused === null ? null : `${focused.instanceId ?? LOCAL_MACHINE_KEY}\u0000${focused.projectCwd}`;
  const reference =
    options.find((o) => o.id === pickedId) ?? options.find((o) => o.id === focusedId) ?? options[0] ?? null;

  // `localMachine` is defined above so both the here and fleet faces share it.
  /** Machines that can run the reference's repository: persistent checkouts first, then ready remote peers via ephemeral fallback. */
  const candidates = useMemo(() => {
    if (reference === null) return [];
    const key = reference.project.repositoryKey;
    const localSource =
      reference.machine.key === LOCAL_MACHINE_KEY
        ? reference.project
        : key !== null
          ? (localMachine?.report?.projects.find((p) => p.repositoryKey === key) ?? null)
          : null;
    const canEphemeral = localSource !== null && localSource.isGitRepo !== false;
    const out: ProjectOption[] = [];
    const seen = new Set<string>();
    if (key === null) {
      out.push(reference);
      seen.add(reference.machine.key);
    } else {
      for (const option of options) {
        if (option.project.repositoryKey !== key) continue;
        if (seen.has(option.machine.key)) continue;
        seen.add(option.machine.key);
        out.push(option.machine.key === reference.machine.key ? reference : option);
      }
    }
    if (canEphemeral && localSource !== null) {
      for (const machine of machines ?? []) {
        if (machine.key === LOCAL_MACHINE_KEY || seen.has(machine.key)) continue;
        if (machine.status !== "ready" || machine.report === null) continue;
        seen.add(machine.key);
        out.push({
          id: `${machine.key}\u0000${localSource.path}`,
          machine,
          project: localSource,
          ephemeral: true,
        });
      }
    }
    return out;
  }, [options, reference, machines, localMachine]);
  /** Capability/tag requirement tokens selectable on the Fleet face. */
  const [requires, setRequires] = useState<string[]>([]);
  const [draftRequire, setDraftRequire] = useState("");
  const readyMachines = useMemo(
    () => (machines ?? []).filter((m) => m.status === "ready" && m.report !== null),
    [machines],
  );
  const availableRequires = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (token: string): void => {
      const normalized = token.trim().toLowerCase();
      if (normalized === "" || seen.has(normalized)) return;
      seen.add(normalized);
      out.push(normalized);
    };
    for (const m of readyMachines) {
      const caps = m.report?.capabilities;
      if (caps == null) continue;
      if (caps.gpus.length > 0) {
        add("gpu");
        for (const gpu of caps.gpus) {
          if (gpu.vendor === "nvidia" || gpu.vendor === "apple" || gpu.vendor === "amd" || gpu.vendor === "intel") {
            add(`gpu:${gpu.vendor}`);
          }
        }
      }
      if (caps.platform === "linux") add("linux");
      else if (caps.platform === "darwin") add("macos");
      else if (caps.platform === "win32") add("windows");
      const arch = caps.arch.toLowerCase();
      if (arch === "arm64" || arch === "x64") add(arch);
      for (const tool of caps.toolchains) add(tool);
      for (const tag of caps.tags) add(tag);
    }
    for (const token of requires) add(token);
    return out;
  }, [readyMachines, requires]);
  const matchingReadyCount = useMemo(() => {
    if (requires.length === 0) return readyMachines.length;
    return readyMachines.filter((m) =>
      requires.every((token) => matchesFleetRequirement(m.report?.capabilities, token)),
    ).length;
  }, [readyMachines, requires]);
  const toggleRequire = (token: string): void => {
    setRequires((prev) => {
      if (prev.includes(token)) return prev.filter((item) => item !== token);
      if (prev.length >= FLEET_REQUIRES_MAX) return prev;
      return [...prev, token];
    });
  };
  const addCustomRequire = (): void => {
    const parsed = parseFleetRequires([draftRequire]);
    if (parsed.length === 0) return;
    const token = parsed[0]!;
    setDraftRequire("");
    setRequires((prev) => {
      if (prev.includes(token) || prev.length >= FLEET_REQUIRES_MAX) return prev;
      return [...prev, token];
    });
  };

  const [runOn, setRunOn] = useState<"auto" | "choose">("auto");
  const [autoCopies, setAutoCopies] = useState(1);
  /** Choose mode: copies per machine key; absent or 0 = not chosen. Keyed to the reference. */
  const [copies, setCopies] = useState<{ referenceId: string | null; byMachine: Record<string, number> }>({
    referenceId: null,
    byMachine: {},
  });
  const byMachine =
    reference !== null && copies.referenceId === reference.id
      ? copies.byMachine
      : reference === null
        ? {}
        : { [reference.machine.key]: 1 };
  const chosen = candidates.filter((c) => (byMachine[c.machine.key] ?? 0) > 0);
  const chosenTotal = chosen.reduce((sum, c) => sum + byMachine[c.machine.key]!, 0);
  const setMachineCopies = (machineKey: string, count: number): void => {
    if (reference === null) return;
    setCopies({ referenceId: reference.id, byMachine: { ...byMachine, [machineKey]: count } });
  };

  const [workspace, setWorkspace] = useState<"checkout" | "worktree">(() => seed?.workspace ?? "worktree");
  const [workspaceTouched, setWorkspaceTouched] = useState(() => seed?.workspace !== undefined);
  const pickWorkspace = (next: "checkout" | "worktree"): void => {
    setWorkspaceTouched(true);
    setWorkspace(next);
  };
  const [planMode, setPlanMode] = useState(false);
  const [syncBase, setSyncBase] = useState<FleetSyncBaseMode>("commit");
  const [hereSyncBase, setHereSyncBase] = useState<"commit" | "commit-and-wip">("commit");
  const [hereEphemeralBranch, setHereEphemeralBranch] = useState("");
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [unsettled, setUnsettled] = useState<FleetDispatchOutcome[]>([]);
  const [runAsSwarm, setRunAsSwarm] = useState(() => seed?.swarm === true);
  const [swarmSpendCapDraft, setSwarmSpendCapDraft] = useState<string>(() => {
    const cap = seed?.instanceId == null ? (state?.swarmDefaultSpendCapUsd ?? null) : null;
    return cap !== null ? String(cap) : "";
  });
  const [swarmSpendCapTouched, setSwarmSpendCapTouched] = useState(false);
  const [swarmApprovalMode, setSwarmApprovalMode] = useState<ApprovalMode | "">("");

  // The fleet checkout rule: several copies on one machine share one checkout,
  // so each needs its own worktree.
  const checkoutDisabled =
    runOn === "auto" ? autoCopies > 1 : chosen.some((c) => byMachine[c.machine.key]! > 1);

  // ---- The here face's selection ------------------------------------------

  const seedId =
    seed !== null && seed.projectCwd !== null
      ? `${seed.instanceId ?? LOCAL_MACHINE_KEY}\u0000${seed.projectCwd}`
      : null;
  // Q3: never silently remote — the default machine is the local checkout
  // when the repository has one, then the seed's host, then the focused
  // tab's host, then simply the first registered pair.
  const seedInstance = seedId === null ? null : seed?.instanceId ?? null;
  const defaultHerePair = (group: HereGroup): HereOption =>
    group.pairs.find((p) => p.instanceId === null) ??
    (seedInstance !== null ? group.pairs.find((p) => p.instanceId === seedInstance) : undefined) ??
    (focused?.instanceId != null ? group.pairs.find((p) => p.instanceId === focused.instanceId) : undefined) ??
    group.pairs[0]!;
  const allHerePairs = useMemo(() => hereGroups.flatMap((g) => g.pairs), [hereGroups]);
  const chainPair =
    allHerePairs.find((o) => o.id === pickedId) ??
    (seedId === null ? undefined : allHerePairs.find((o) => o.id === seedId)) ??
    (focusedId === null ? undefined : allHerePairs.find((o) => o.id === focusedId)) ??
    allHerePairs[0] ??
    null;
  // The picked pair scopes the repository group; with nothing picked the
  // legacy chain (seed → focused → first) decides which repository opens,
  // and within it Q3 picks the machine — a remote seed never silently
  // defaults to its own host when a local checkout exists.
  const hereGroup =
    pickedRepoId === null
      ? hereGroups.find((g) => chainPair !== null && g.pairs.some((p) => p.id === chainPair.id)) ?? null
      : hereGroups.find((g) => g.id === pickedRepoId) ?? null;
  const pickedPair = pickedId === null ? null : allHerePairs.find((o) => o.id === pickedId) ?? null;
  const selection =
    hereGroup === null
      ? chainPair
      : pickedPair !== null && hereGroup.pairs.some((p) => p.id === pickedPair.id)
        ? pickedPair
        : defaultHerePair(hereGroup);
  const pickRepository = (id: string): void => {
    const group = hereGroups.find((g) => g.id === id);
    if (group === undefined) return;
    setPickedRepoId(id);
    setPickedId(defaultHerePair(group).id);
  };
  const isEphemeral = selection?.ephemeral === true;
  const instanceId = selection?.instanceId ?? null;
  const projectCwd = selection?.projectCwd ?? "";
  const targetMachineInfo =
    instanceId === null ? null : ((machines ?? []).find((m) => m.key === instanceId) ?? null);
  const targetMachineProject =
    targetMachineInfo?.report?.projects.find((p) => p.path === projectCwd) ?? null;
  const hereUsesForwardedKeys =
    instanceId !== null &&
    targetMachineInfo?.status === "ready" &&
    targetMachineInfo.report !== null &&
    (targetMachineInfo.report.configuredProviders?.length ?? 0) === 0 &&
    (isEphemeral || targetMachineProject?.providerReady !== true);
  // null repoRoot (not undefined — undefined means the listing hasn't loaded
  // yet) means the project isn't a git repository at all: no worktree there.
  const info = selection === null ? undefined : branches[projectKey(instanceId, projectCwd)];
  const notGit = info?.repoRoot === null;
  const herePolicy = effectiveWorkspacePolicy(state, projectCwd || undefined, instanceId);
  const hereOccupied = useStore((s) =>
    selection === null ? false : checkoutOccupant(s, projectCwd, undefined, instanceId) !== null,
  );
  useEffect(() => {
    if (face !== "here" || workspaceTouched || selection === null) return;
    if (notGit || planMode) {
      setWorkspace("checkout");
      return;
    }
    if (herePolicy === "worktree") {
      setWorkspace("worktree");
    } else if (herePolicy === "checkout") {
      setWorkspace("checkout");
    } else {
      setWorkspace(hereOccupied ? "worktree" : "checkout");
    }
  }, [face, workspaceTouched, selection, notGit, planMode, herePolicy, hereOccupied]);
  // The checkout's own branch cannot be worked in twice: git would refuse
  // the second checkout, so the candidate list drops it.
  const otherBranches = (info?.branches ?? []).filter((name) => name !== info?.current);

  // The local worktree fields, mirroring NewWorktreeSessionDialog: null baseRef
  // cuts from the checkout's HEAD; baseBranch (issue #405) null = cut from
  // baseRef, ""/name = create that base branch from baseRef first.
  const [source, setSource] = useState<"new" | "existing">("new");
  const [branch, setBranch] = useState(() => mintBranchName(worktreeBranchPrefix(projectCwd)));
  const [baseRef, setBaseRef] = useState<string | null>(null);
  const [baseBranch, setBaseBranch] = useState<string | null>(null);
  const [existingBranch, setExistingBranch] = useState("");
  const [error, setError] = useState<string | null>(null);

  // A minted branch names its project: when the picked project changes, re-mint.
  const mintedForRef = useRef(selection?.id ?? "");
  useEffect(() => {
    const id = selection?.id ?? "";
    if (id === mintedForRef.current) return;
    mintedForRef.current = id;
    setBranch(mintBranchName(worktreeBranchPrefix(selection?.projectCwd ?? "")));
    setExistingBranch("");
  }, [selection]);

  useEffect(() => {
    if (existingBranch === "" && otherBranches.length > 0) setExistingBranch(otherBranches[0]);
  }, [otherBranches, existingBranch]);

  // The existing list is opened rarely; refresh it when the segment is
  // picked so a branch created outside omp-ui shows up (local refs only).
  const worktreeHere = face === "here" && !isEphemeral && !notGit && workspace === "worktree";
  useEffect(() => {
    if (worktreeHere && source === "existing" && selection !== null) {
      void refreshBranches(projectCwd, { fetchUpstream: false }, instanceId);
    }
  }, [worktreeHere, source, selection, projectCwd, instanceId, refreshBranches]);

  const effectiveWorkspace =
    face === "fleet"
      ? checkoutDisabled
        ? "worktree"
        : workspace
      : isEphemeral || notGit
        ? "checkout"
        : workspace;
  const targets = runOn === "auto" ? candidates : chosen;
  const commitsDiffer =
    new Set(targets.filter((c) => !c.ephemeral).map((c) => c.project.headCommit).filter((commit) => commit !== null)).size > 1;
  const hasRemoteTarget = useMemo(() => {
    if (runOn === "auto") {
      return readyMachines.some((m) => m.key !== LOCAL_MACHINE_KEY);
    }
    return chosen.some((c) => c.machine.key !== LOCAL_MACHINE_KEY);
  }, [runOn, readyMachines, chosen]);
  const showSyncBase = effectiveWorkspace === "worktree" && hasRemoteTarget;
  // The machine's display name, not the Where segment label: the fleet face
  // names the local machine "This computer" in copy steppers and outcomes.
  const nameOf = (machine: Pick<FleetMachine, "nickname">): string =>
    machine.nickname ?? "This computer";
  const hostInstance =
    instanceId === null
      ? null
      : (state?.remoteInstances.find((i) => i.id === instanceId) ?? null);
  const hostSwarmEnabled =
    instanceId === null
      ? state?.swarmEnabled === true
      : hostInstance?.swarmEnabled === true;
  const hostDefaultSwarmSpendCapUsd =
    instanceId === null ? (state?.swarmDefaultSpendCapUsd ?? null) : null;
  const remoteSurface = useRemoteSurface();
  const swarmEligible = face === "here" && !isEphemeral && hostSwarmEnabled && !planMode && !remoteSurface;
  const effectiveSwarm = swarmEligible && runAsSwarm;
  const untrustedScopeKey = `${instanceId ?? "local"}:${projectCwd ?? ""}`;
  const defaultUntrusted = useMemo(() => {
    if (!projectCwd) return false;
    const hostProjects =
      instanceId === null
        ? (state?.projects ?? [])
        : (hostInstance?.projects ?? []);
    const hostSessions = hostProjects.find((p) => p.project.path === projectCwd)?.sessions ?? [];
    return hostSessions.some(
      (s) => s.settledAtMs === null && s.untrusted === true,
    );
  }, [instanceId, projectCwd, state?.projects, hostInstance?.projects]);
  const [untrustedChoice, setUntrustedChoice] = useState<{ key: string; value: boolean } | null>(null);
  const effectiveUntrusted =
    untrustedChoice?.key === untrustedScopeKey ? untrustedChoice.value : defaultUntrusted;
  useEffect(() => {
    if (!hostSwarmEnabled || planMode || isEphemeral) setRunAsSwarm(false);
  }, [hostSwarmEnabled, planMode, isEphemeral]);
  useEffect(() => {
    if (swarmSpendCapTouched) return;
    setSwarmSpendCapDraft(
      hostDefaultSwarmSpendCapUsd !== null ? String(hostDefaultSwarmSpendCapUsd) : "",
    );
  }, [hostDefaultSwarmSpendCapUsd, swarmSpendCapTouched]);

  const canSubmit =
    face === "fleet"
      ? !busy && reference !== null && prompt.trim() !== "" && (runOn === "auto" || chosenTotal > 0)
      : !busy &&
        selection !== null &&
        (!effectiveSwarm || prompt.trim() !== "") &&
        (isEphemeral ||
          effectiveWorkspace === "checkout" ||
          (info !== undefined &&
            info.repoRoot !== null &&
            !(source === "existing" && otherBranches.length === 0) &&
            !(source === "new" && baseBranch !== null && baseBranch.trim() === "")));
  const close = (): void => {
    if (!busy) closeNewSessionDialog();
  };

  /** Set by a background launch: the prompt takes focus back once it re-enables. */
  const promptBox = useRef<HTMLTextAreaElement | null>(null);
  const refocusPrompt = useRef(false);
  useEffect(() => {
    if (busy || !refocusPrompt.current) return;
    refocusPrompt.current = false;
    promptBox.current?.focus();
  }, [busy]);

  const submit = async (background = false): Promise<void> => {
    if (!canSubmit) return;
    if (face === "fleet") {
      // A dispatch already runs elsewhere; it has no foreground to skip.
      if (background) return;
      if (reference === null) return;
      const picks: FleetTargetPick[] = [];
      if (runOn === "choose") {
        for (const c of chosen) {
          for (let i = 0; i < byMachine[c.machine.key]!; i++) {
            picks.push({ machineKey: c.machine.key, projectCwd: c.project.path });
          }
        }
      }
      const req: FleetDispatchRequest = {
        targets:
          runOn === "auto"
            ? {
                kind: "auto",
                reference: { machineKey: reference.machine.key, projectCwd: reference.project.path },
                count: autoCopies,
              }
            : { kind: "explicit", picks },
        prompt,
        title: title.trim() === "" ? null : title.trim(),
        workspace: effectiveWorkspace,
        planMode,
        ...(requires.length > 0 ? { requires } : {}),
        ...(showSyncBase ? { syncBase } : {}),
      };
      setBusy(true);
      const result = await dispatchFleet(req);
      setBusy(false);
      if (result === null) return;
      const notStarted = result.outcomes.filter((o) => o.status !== "started");
      if (notStarted.length === 0) {
        closeNewSessionDialog();
        openFleet();
        return;
      }
      setUnsettled(notStarted);
      return;
    }
    if (selection === null) return;
    const worktree = isEphemeral
      ? null
      : effectiveWorkspace === "worktree"
        ? source === "new"
          ? { mint: { branch, baseRef, baseBranch } }
          : { checkout: { branch: existingBranch } }
        : null;
    setBusy(true);
    setError(null);
    try {
      // A null return means the spawn already reported its failure — close
      // anyway; a thrown worktree spawn (git's stderr) stays inline here.
      const landed = await launchSession(isEphemeral ? (selection.localSourceCwd ?? projectCwd) : projectCwd, {
        instanceId,
        prompt: effectiveSwarm ? undefined : prompt,
        title,
        planMode: effectiveSwarm ? false : planMode,
        worktree,
        background,
        ...(effectiveUntrusted ? { untrusted: true } : {}),
        ...(isEphemeral
          ? {
              ephemeral: true,
              syncBase: hereSyncBase,
              ephemeralBranch: hereEphemeralBranch.trim() || null,
            }
          : {}),
      });
      if (effectiveSwarm && landed !== null) {
        const trimmedCap = swarmSpendCapDraft.trim();
        let spendCapUsd: number | null | undefined;
        if (trimmedCap === "") {
          spendCapUsd = null;
        } else {
          const parsed = Number(trimmedCap);
          if (Number.isFinite(parsed) && parsed === 0) spendCapUsd = null;
          else if (Number.isFinite(parsed) && parsed > 0 && parsed <= 1000) spendCapUsd = parsed;
        }
        await startSwarm(landed, prompt.trim(), {
          ...(title.trim() !== "" ? { title: title.trim() } : {}),
          ...(spendCapUsd !== undefined ? { spendCapUsd } : {}),
          ...(swarmApprovalMode !== "" ? { approvalMode: swarmApprovalMode } : {}),
        });
      }
      if (!background) {
        closeNewSessionDialog();
        return;
      }
      // Background (issue #982): the dialog stays for the next ask. A spawn
      // that never landed keeps the draft; it was already reported.
      if (landed !== null) {
        setPrompt("");
        setTitle("");
        // The branch just used is checked out now: the next launch needs its own.
        if (worktree !== null) {
          if (source === "new") {
            setBranch(nextMintedWorktreeBranch(branch, worktreeBranchPrefix(projectCwd)));
            // A base created by this launch exists now: the next one cuts from it.
            if (baseBranch !== null) {
              setBaseRef(baseBranch.trim());
              setBaseBranch(null);
            }
          } else {
            setSource("new");
          }
        }
      }
      refocusPrompt.current = true;
      setBusy(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!matchesHotkey(event.nativeEvent, backgroundChord) || face !== "here") return;
    event.preventDefault();
    void submit(true);
  };

  return (
    <ConfirmDialog
      kicker="New session"
      title="Start work"
      tone="signal"
      onClose={close}
      width="w-[32rem]"
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          {face === "here" && (
            <Button
              variant="outline"
              tone="signal"
              disabled={!canSubmit}
              title={`Start the session without switching to it; the dialog stays open for the next one (${formatHotkey(backgroundChord)})`}
              onClick={() => void submit(true)}
            >
              Start in background
              <span className="ml-1.5 font-mono text-xs opacity-70">{formatHotkey(backgroundChord)}</span>
            </Button>
          )}
          <Button variant="solid" tone="signal" disabled={!canSubmit} onClick={() => void submit()}>
            {busy ? "Starting…" : "Start session"}
          </Button>
        </>
      }
    >
      <div className="space-y-4" onKeyDown={onKeyDown}>
        {joined.length > 0 && (
          <div>
            <p className={LABEL}>Where</p>
            <div className="mt-1.5">
              <ChoiceCapsule
                label="Where"
                value={face}
                options={[
                  { value: "here", label: "This computer or one member" },
                  { value: "fleet", label: "Multiple machines" },
                ]}
                onChange={setWhere}
              />
            </div>
          </div>
        )}

        {face === "here" ? (
          selection === null ? (
            <p className="text-xs text-ink-faint">No project is registered yet.</p>
          ) : (
            <>
              <div>
                <label htmlFor="newsession-project" className={LABEL}>
                  Project
                </label>
                <select
                  id="newsession-project"
                  value={hereGroup?.id ?? ""}
                  disabled={busy}
                  onChange={(event) => pickRepository(event.target.value)}
                  className={FIELD}
                >
                  {hereRepositories.map(([key, list]) => (
                    <optgroup key={key ?? ""} label={key ?? "No repository key"}>
                      {list.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="newsession-machine" className={LABEL}>
                  Machine
                </label>
                <select
                  id="newsession-machine"
                  value={selection.id}
                  disabled={busy}
                  onChange={(event) => setPickedId(event.target.value)}
                  className={FIELD}
                >
                  {(hereGroup?.pairs ?? []).map((option) => {
                    const nickname =
                      option.instanceId === null
                        ? "This computer"
                        : (joined.find((instance) => instance.id === option.instanceId)?.nickname ??
                          option.instanceId);
                    return (
                      <option key={option.id} value={option.id} title={option.title}>
                        {option.ephemeral ? `${nickname} (ephemeral workspace)` : nickname}
                      </option>
                    );
                  })}
                </select>
                {isEphemeral && (
                  <p className={HINT}>
                    Starts in a disposable git workspace synced from this computer. Pull commits back locally from the session menu when done.
                  </p>
                )}
                {hereUsesForwardedKeys && (
                  <p className="mt-1.5 text-xs leading-snug text-copper">
                    Uses this computer's API keys (forwarded in RAM for this session).
                  </p>
                )}
              </div>

              <div className="flex flex-wrap gap-6">
                {isEphemeral ? (
                  <div>
                    <p className={LABEL}>Sync base commit</p>
                    <div className="mt-1.5">
                      <ChoiceCapsule
                        label="Sync base commit"
                        value={hereSyncBase}
                        options={[
                          { value: "commit", label: "HEAD" },
                          { value: "commit-and-wip", label: "HEAD + WIP" },
                        ]}
                        onChange={setHereSyncBase}
                      />
                    </div>
                  </div>
                ) : (
                  <div>
                    <p className={LABEL}>Workspace</p>
                    <div className="mt-1.5">
                      <ChoiceCapsule
                        label="Workspace"
                        value={effectiveWorkspace}
                        options={[
                          { value: "checkout", label: "Project checkout" },
                          {
                            value: "worktree",
                            label: "New worktree",
                            disabled: notGit,
                            title: notGit ? "This project isn't inside a git repo, so there's nothing to worktree." : undefined,
                          },
                        ]}
                        onChange={pickWorkspace}
                      />
                    </div>
                  </div>
                )}
                <div>
                  <p className={LABEL}>Mode</p>
                  <div className="mt-1.5">
                    <ChoiceCapsule
                      label="Mode"
                      value={planMode ? "plan" : "build"}
                      options={[
                        { value: "build", label: "Build" },
                        { value: "plan", label: "Plan" },
                      ]}
                      onChange={(mode) => setPlanMode(mode === "plan")}
                    />
                  </div>
                </div>
              </div>

              {isEphemeral && (
                <div>
                  <label htmlFor="newsession-ephemeral-branch" className={LABEL}>
                    Branch (optional)
                  </label>
                  <input
                    id="newsession-ephemeral-branch"
                    value={hereEphemeralBranch}
                    disabled={busy}
                    placeholder="Auto-generated branch name"
                    spellCheck={false}
                    onChange={(event) => setHereEphemeralBranch(event.target.value)}
                    className={FIELD}
                  />
                </div>
              )}
              {worktreeHere && (
                <>
                  <ChoiceCapsule
                    label="Branch"
                    value={source}
                    onChange={setSource}
                    options={[
                      { value: "new", label: "New branch" },
                      {
                        value: "existing",
                        label: "Existing branch",
                        disabled: otherBranches.length === 0,
                        title: otherBranches.length === 0 ? "No other local branch to check out" : undefined,
                      },
                    ]}
                  />
                  {source === "new" ? (
                    <WorktreeBranchFields
                      projectCwd={projectCwd}
                      instanceId={instanceId}
                      branch={branch}
                      onBranchChange={setBranch}
                      baseRef={baseRef}
                      onBaseRefChange={setBaseRef}
                      baseBranch={baseBranch}
                      onBaseBranchChange={setBaseBranch}
                      idPrefix="newsession"
                    />
                  ) : (
                    <div>
                      <label htmlFor="newsession-existing" className="block text-xs text-ink-faint">
                        Branch to check out
                      </label>
                      <select
                        id="newsession-existing"
                        value={existingBranch}
                        onChange={(event) => setExistingBranch(event.target.value)}
                        className="mt-1.5 w-full rounded-md border border-line bg-void px-2 py-1.5 font-mono text-xs text-ink outline-none focus:border-ink-mid"
                      >
                        {otherBranches.map((name) => (
                          <option key={name} value={name}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1.5 text-xs leading-snug text-ink-faint">
                        Cut point for diffs and merge-back is the repo's default branch
                      </p>
                    </div>
                  )}
                </>
              )}
              {face === "here" && (
                <div className="rounded-md border border-line-soft bg-void/40 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="block text-xs font-medium text-ink">Untrusted project</span>
                      <span className="mt-0.5 block text-xs leading-snug text-ink-faint">
                        omp ignores this project&apos;s config, instructions, and extensions, and turns off language servers. The agent can still read, edit, and run files here.
                      </span>
                    </div>
                    <Switch
                      on={effectiveUntrusted}
                      disabled={busy}
                      onChange={(next) => setUntrustedChoice({ key: untrustedScopeKey, value: next })}
                      label="Untrusted project"
                    />
                  </div>
                </div>
              )}
              {swarmEligible && (
                <div className="space-y-2.5 rounded-md border border-line-soft bg-void/40 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <span className="block text-xs font-medium text-ink">Run as swarm</span>
                      <span className="mt-0.5 block text-xs leading-snug text-ink-faint">
                        Start as a swarm coordinator with named workers and a shared board.
                      </span>
                    </div>
                    <Switch
                      on={effectiveSwarm}
                      disabled={busy}
                      onChange={(next) => setRunAsSwarm(next)}
                      label="Run as swarm"
                    />
                  </div>
                  {effectiveSwarm && (
                    <div className="grid grid-cols-2 gap-3 border-t border-line-soft pt-2.5">
                      <div>
                        <label htmlFor="newsession-swarm-spend-cap" className={LABEL}>
                          Spend cap (USD)
                        </label>
                        <input
                          id="newsession-swarm-spend-cap"
                          type="number"
                          step="0.01"
                          min="0"
                          max="1000"
                          disabled={busy}
                          value={swarmSpendCapDraft}
                          placeholder="Uncapped"
                          onChange={(event) => {
                            setSwarmSpendCapTouched(true);
                            setSwarmSpendCapDraft(event.target.value);
                          }}
                          className={FIELD}
                        />
                      </div>
                      <div>
                        <label htmlFor="newsession-swarm-approval" className={LABEL}>
                          Approval mode
                        </label>
                        <select
                          id="newsession-swarm-approval"
                          disabled={busy}
                          value={swarmApprovalMode}
                          onChange={(event) =>
                            setSwarmApprovalMode(event.target.value as ApprovalMode | "")
                          }
                          className={FIELD}
                        >
                          <option value="">Default</option>
                          <option value="always-ask">Always ask</option>
                          <option value="always-ask-cached">Always ask (cached)</option>
                          <option value="write">Auto-approve writes</option>
                          <option value="yolo">Yolo</option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div>
                <label htmlFor="newsession-title" className={LABEL}>
                  Title (optional)
                </label>
                <input
                  id="newsession-title"
                  value={title}
                  maxLength={FLEET_TITLE_MAX}
                  disabled={busy}
                  placeholder="Derived from the prompt's first line"
                  spellCheck={false}
                  onChange={(event) => setTitle(event.target.value)}
                  className={FIELD}
                />
              </div>

              <div>
                <label htmlFor="newsession-prompt" className={LABEL}>
                  Prompt
                </label>
                <textarea
                  ref={promptBox}
                  id="newsession-prompt"
                  rows={5}
                  value={prompt}
                  maxLength={FLEET_PROMPT_MAX}
                  disabled={busy}
                  spellCheck={false}
                  onChange={(event) => setPrompt(event.target.value)}
                  className={`${FIELD} resize-none`}
                  data-modal-initial-focus
                />
                <p className={HINT}>
                  {effectiveSwarm
                    ? "Required. Describes the task for the swarm coordinator."
                    : "Optional. An empty prompt starts an idle session."}
                </p>
              </div>

              {error !== null && <p className="text-xs leading-relaxed text-rose">{error}</p>}
            </>
          )
        ) : load.status === "error" ? (
          <p className="text-xs leading-relaxed text-rose">{load.message}</p>
        ) : machines === null ? (
          <p className="text-xs text-ink-faint">Reading fleet machines…</p>
        ) : reference === null ? (
          <p className="text-xs text-ink-faint">No ready fleet machine has a project yet.</p>
        ) : (
          <>
            <div>
              <label htmlFor="newsession-project" className={LABEL}>
                Project
              </label>
              <select
                id="newsession-project"
                value={reference.id}
                disabled={busy}
                onChange={(event) => setPickedId(event.target.value)}
                className={FIELD}
              >
                {grouped.map(([key, list]) => (
                  <optgroup key={key ?? ""} label={key ?? "No repository key"}>
                    {list.map((option) => (
                      <option key={option.id} value={option.id}>
                        {nameOf(option.machine)} · {option.project.name} — {option.project.path}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <div>
              <p className={LABEL}>Run on</p>
              <div className="mt-1.5 flex items-center gap-3">
                <ChoiceCapsule
                  label="Run on"
                  value={runOn}
                  options={[
                    { value: "auto", label: "Auto" },
                    { value: "choose", label: "Choose machines" },
                  ]}
                  onChange={setRunOn}
                />
                {runOn === "auto" && (
                  <label className="flex items-center gap-1.5 text-xs text-ink-mid">
                    Copies
                    <select
                      aria-label="Copies"
                      value={autoCopies}
                      disabled={busy}
                      onChange={(event) => setAutoCopies(Number(event.target.value))}
                      className="h-6 rounded-md border border-line bg-raised px-1.5 text-xs text-ink-mid"
                    >
                      {Array.from({ length: FLEET_BATCH_MAX }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              {runOn === "choose" &&
                candidates.length <= 1 &&
                !(
                  (reference.machine.key === LOCAL_MACHINE_KEY
                    ? reference.project
                    : reference.project.repositoryKey !== null
                      ? (localMachine?.report?.projects.find((p) => p.repositoryKey === reference.project.repositoryKey) ?? null)
                      : null) !== null &&
                  (reference.machine.key === LOCAL_MACHINE_KEY
                    ? reference.project.isGitRepo !== false
                    : (localMachine?.report?.projects.find((p) => p.repositoryKey === reference.project.repositoryKey)?.isGitRepo ?? true) !== false)
                ) && (
                  <p className={HINT}>This project cannot be sent as an ephemeral workspace (requires a local git repository).</p>
                )}
              {runOn === "choose" && (
                <ul className="mt-2 space-y-1">
                  {candidates.map((c) => {
                    const count = byMachine[c.machine.key] ?? 0;
                    const name = nameOf(c.machine);
                    const usesForwardedKeys =
                      c.machine.key !== LOCAL_MACHINE_KEY &&
                      (c.machine.report?.configuredProviders?.length ?? 0) === 0 &&
                      !(c.ephemeral ? false : c.project.providerReady);
                    return (
                      <li
                        key={c.machine.key}
                        className="flex items-center gap-2.5 rounded-md border border-line bg-raised px-3 py-1.5 text-xs text-ink-mid"
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={count > 0}
                            disabled={busy || (count === 0 && chosenTotal >= FLEET_BATCH_MAX)}
                            onChange={(event) => setMachineCopies(c.machine.key, event.target.checked ? 1 : 0)}
                            className="size-3.5 accent-current"
                          />
                          <span className="truncate">{name}</span>
                          <span className="min-w-0 truncate font-mono text-xs text-ink-faint">
                            {c.ephemeral ? "Ephemeral workspace" : c.project.path}
                          </span>
                          {usesForwardedKeys && (
                            <span className="shrink-0 text-xs text-copper" title="This host has no local model credentials; API keys from this computer will be forwarded in RAM for the session.">
                              Uses this computer's API keys
                            </span>
                          )}
                        </label>
                        {count > 0 && (
                          <span className="flex shrink-0 items-center gap-1" aria-label={`Copies on ${name}`}>
                            <IconButton
                              label={`One fewer copy on ${name}`}
                              disabled={busy || count <= 1}
                              onClick={() => setMachineCopies(c.machine.key, count - 1)}
                            >
                              <span aria-hidden className="text-xs">−</span>
                            </IconButton>
                            <span className="w-4 text-center font-mono text-xs tabular-nums text-ink">{count}</span>
                            <IconButton
                              label={`One more copy on ${name}`}
                              disabled={busy || chosenTotal >= FLEET_BATCH_MAX}
                              onClick={() => setMachineCopies(c.machine.key, count + 1)}
                            >
                              <IconPlus />
                            </IconButton>
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between gap-2">
                <p className={LABEL}>Requires (optional)</p>
                {requires.length > 0 && (
                  <span
                    data-fleet-requires-match
                    className={
                      matchingReadyCount === 0
                        ? "text-xs text-rose"
                        : "text-xs text-ink-faint"
                    }
                  >
                    {matchingReadyCount === 1
                      ? "1 ready machine matches"
                      : `${matchingReadyCount} ready machines match`}
                  </span>
                )}
              </div>
              {availableRequires.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="Required capabilities">
                  {availableRequires.map((token) => {
                    const active = requires.includes(token);
                    return (
                      <button
                        key={token}
                        type="button"
                        disabled={busy || (!active && requires.length >= FLEET_REQUIRES_MAX)}
                        aria-pressed={active}
                        data-require-chip={token}
                        onClick={() => toggleRequire(token)}
                        className={
                          active
                            ? "inline-flex items-center rounded border border-signal bg-signal/15 px-1.5 py-0.5 font-mono text-xs text-ink transition-colors"
                            : "inline-flex items-center rounded border border-line bg-raised px-1.5 py-0.5 font-mono text-xs text-ink-mid transition-colors hover:border-ink-mid hover:text-ink"
                        }
                      >
                        {token}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  type="text"
                  value={draftRequire}
                  disabled={busy || requires.length >= FLEET_REQUIRES_MAX}
                  spellCheck={false}
                  placeholder="Add requirement (e.g. gpu:nvidia, cuda, docker)"
                  aria-label="Add requirement"
                  className="min-w-0 flex-1 rounded-md border border-line bg-void px-2 py-1 font-mono text-xs text-ink outline-none placeholder:text-ink-faint focus:border-ink-mid"
                  onChange={(event) => setDraftRequire(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addCustomRequire();
                    }
                  }}
                />
                <Button
                  size="xs"
                  disabled={busy || draftRequire.trim() === "" || requires.length >= FLEET_REQUIRES_MAX}
                  onClick={addCustomRequire}
                >
                  Add
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap gap-6">
              <div>
                <p className={LABEL}>Workspace</p>
                <div className="mt-1.5">
                  <ChoiceCapsule
                    label="Workspace"
                    value={effectiveWorkspace}
                    options={[
                      { value: "worktree", label: "New worktree" },
                      {
                        value: "checkout",
                        label: "Project checkout",
                        disabled: checkoutDisabled,
                        title: checkoutDisabled ? "Several copies on one machine each need their own worktree." : undefined,
                      },
                    ]}
                    onChange={pickWorkspace}
                  />
                </div>
              </div>
              <div>
                <p className={LABEL}>Mode</p>
                <div className="mt-1.5">
                  <ChoiceCapsule
                    label="Mode"
                    value={planMode ? "plan" : "build"}
                    options={[
                      { value: "build", label: "Build" },
                      { value: "plan", label: "Plan" },
                    ]}
                    onChange={(mode) => setPlanMode(mode === "plan")}
                  />
                </div>
              </div>
            </div>

            {showSyncBase && (
              <div>
                <p className={LABEL}>Sync base commit</p>
                <div className="mt-1.5">
                  <ChoiceCapsule
                    label="Sync base commit"
                    value={syncBase}
                    options={[
                      { value: "commit", label: "HEAD" },
                      { value: "commit-and-wip", label: "HEAD + WIP" },
                      { value: "none", label: "Remote default" },
                    ]}
                    onChange={setSyncBase}
                  />
                </div>
              </div>
            )}

            {commitsDiffer && <p className="text-xs leading-relaxed text-copper">Machines are on different commits; each worktree starts from its own checkout.</p>}

            <div>
              <label htmlFor="newsession-title" className={LABEL}>
                Title (optional)
              </label>
              <input
                id="newsession-title"
                value={title}
                maxLength={FLEET_TITLE_MAX}
                disabled={busy}
                placeholder="Derived from the prompt's first line"
                spellCheck={false}
                onChange={(event) => setTitle(event.target.value)}
                className={FIELD}
              />
            </div>

            <div>
              <label htmlFor="newsession-prompt" className={LABEL}>
                Prompt
              </label>
              <textarea
                id="newsession-prompt"
                rows={5}
                value={prompt}
                maxLength={FLEET_PROMPT_MAX}
                disabled={busy}
                spellCheck={false}
                onChange={(event) => setPrompt(event.target.value)}
                className={`${FIELD} resize-none`}
                data-modal-initial-focus
              />
              <p className={HINT}>Required. Each dispatched session starts with this prompt.</p>
            </div>

            {unsettled.length > 0 && (
              <ul className="space-y-1 text-xs leading-relaxed">
                {unsettled.map((o) => {
                  const machine = machines.find((m) => m.key === o.machineKey);
                  return (
                    <li key={o.dispatchId} className={o.status === "failed" ? "text-rose" : "text-copper"}>
                      {o.status !== "started" &&
                        (o.status === "failed" ? `${machine === undefined ? o.machineKey : nameOf(machine)}: failed — ${o.message}` : `${machine === undefined ? o.machineKey : nameOf(machine)}: outcome unknown — ${o.message}`)}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </ConfirmDialog>
  );
}
