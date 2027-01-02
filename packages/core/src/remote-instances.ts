/**
 * Remote instances (issue #416): the pure half. Validation, URL normalization,
 * and the channel allowlists the main-process proxy enforces. Zero `node:`
 * imports — the renderer imports this module for the settings form; the
 * credential store lives in remote-instance-store.ts.
 */

import { CONTROL_CHARS } from "./fleet";
import { FLEET_PAIR_QUERY_PARAM } from "./fleet-peers";

export const REMOTE_INSTANCE_NICKNAME_MAX = 32;

/** Canonical SPKI SHA-256 fingerprint (`sha256:<43 base64url chars>`). */
export const TLS_FINGERPRINT_PATTERN = /^sha256:[A-Za-z0-9_-]{43}$/;

/** Trims and validates a TLS SPKI SHA-256 fingerprint. Rejects with a user-facing message. */
export function validateTlsFingerprint(raw: string): string {
  const fp = raw.trim();
  if (!TLS_FINGERPRINT_PATTERN.test(fp)) {
    throw new Error("TLS fingerprint must look like sha256:<43 base64url characters>");
  }
  return fp;
}

/** Trims, enforces 1–32 code points and no control characters. Rejects with a user-facing message. */
export function validateNickname(raw: string): string {
  const nickname = raw.trim();
  if (nickname === "") throw new Error("nickname is empty");
  if (CONTROL_CHARS.test(nickname)) throw new Error("nickname must not contain control characters");
  if ([...nickname].length > REMOTE_INSTANCE_NICKNAME_MAX) {
    throw new Error(`nickname must be at most ${REMOTE_INSTANCE_NICKNAME_MAX} characters`);
  }
  return nickname;
}

/** `new URL(url).host` — hostname plus explicit port. */
export function defaultNickname(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/**
 * Accepts `http(s)://host[:port][/][?t=token][&pair=code][&fp=sha256:...]`. Returns the origin,
 * the token found in `?t=`, the pairing code found in `?pair=`, and the TLS fingerprint found in
 * `?fp=`, if any. Rejects other schemes, credentials in the authority, and unparsable input
 * with a user-facing message.
 */
export function normalizeInstanceUrl(raw: string): {
  origin: string;
  token: string | null;
  pairingCode: string | null;
  tlsFingerprint: string | null;
} {
  const text = raw.trim();
  if (text === "") throw new Error("connection URL is empty");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error("connection URL must look like http://host:port");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("connection URL must start with http:// or https://");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("connection URL must not carry a username or password");
  }
  if (url.hostname === "") throw new Error("connection URL must name a host");
  const token = url.searchParams.get("t");
  const pairingCode = url.searchParams.get(FLEET_PAIR_QUERY_PARAM);
  const fp = url.searchParams.get("fp");
  return {
    origin: url.origin,
    token: token === null || token === "" ? null : token,
    pairingCode: pairingCode === null || pairingCode === "" ? null : pairingCode,
    tlsFingerprint: fp === null || fp === "" ? null : fp,
  };
}

/** Case-insensitive uniqueness among the given nicknames (excluding `exceptId`). */
export function assertNicknameUnique(
  nickname: string,
  existing: ReadonlyArray<{ id: string; nickname: string }>,
  exceptId: string | null,
): void {
  const wanted = nickname.toLowerCase();
  for (const entry of existing) {
    if (entry.id === exceptId) continue;
    if (entry.nickname.toLowerCase() === wanted) {
      throw new Error(`an instance named "${entry.nickname}" already exists`);
    }
  }
}

export interface RemoteInstanceRecord {
  id: string;
  nickname: string;
  url: string;
  addedAt: string;
  tlsFingerprint?: string | null;
}

/** Request channels whose first argument is the owning tabId; main routes them to that tab's instance. */
export const TAB_ROUTED_REQUESTS: ReadonlySet<string> = new Set<string>([
  "session:hibernatePlanSource",
  "session:settle",
  "session:unsettle",
  // The first-title claim belongs to the tab's owning instance (issue #1090):
  // a second client viewing a remote tab claims through the join, at the owner.
  "session:claimFirstTitle",
  "session:switchMode",
  "session:deletePreview",
  "session:delete",
  "session:fork",
  // A session reference names the owner's machine and its path there (#984).
  "session:reference",
  "session:setAdvisor",
  "session:setApprovalMode",
  "session:setModel",
  "session:setSubagentModels",
  "session:setSnoozed",
  "session:setPinned",
  // Pull request links live on the session's host (issue #985).
  "session:setAutoSettleOnMerge",
  "session:refreshPullRequests",
  // A held prompt waits on the session's host (issue #986).
  "session:holdPrompt",
  "session:cancelHeldPrompt",
  "session:sendHeldPromptNow",
  // A scheduled prompt fires on the session's host (issue #987).
  "session:setScheduledPrompt",
  "session:clearScheduledPrompt",
  "session:runScheduledPromptNow",
  "plan:read",
  // A side question's files live beside the session, on its host.
  "side-question:delete",
  "plan:answer",
  // A project request's card is answered at the session's host (#1228).
  "project-request:answer",
  // Held-secret 1-click answers, denials, and revocations carry zero secret bytes (ADR-0105).
  // `secret-request:answer-new` is intentionally excluded: plaintext entry is desktop-owner-local only.
  "secret-request:answer-held",
  "secret:revoke",
  "secret:revoke-all",
  "plan:dismiss",
  "session:restart",
  "session:convert-to-worktree",
  "session:reserve-checkout",
  "worktree:sync",
  "worktree:discarded",
  "worktree:applyDiscarded",
  "worktree:renameBranch",
  "session:release-worktree",
  "session:capabilities",
  "session:council-status",
  "session:modelCatalog",
  "session:tool-enabled",
  "session:capability-overrides",
  "pty:pasteImage",
  // Document Attachments materialize on the owning instance's machine (ADR-0044),
  // and so do a native prompt's image copies (issue #993).
  "session:attachDocument",
  "session:attachImage",
  // A stashed draft re-captures a path-only document's bytes on its host (#989).
  "session:readDocument",
  // A spill read runs where the session's files live (#1236).
  "session:readSpill",
  // Session-local Editor files and link checks resolve on the owning instance (#1757).
  "session:readLocalFile",
  "session:checkLocalFiles",
  "session:readEvalMedia",
  "session:readOriginalImage",
  "session:mediaCatalog",
  "pty:pasteDocument",
  "shell:spawn",
  "browser-pane:ensure",
  "browser-pane:pick",
  "device-pane:ensure",
  "device-pane:act",
  // Collab commands carry the owning tab (#686): a remote control-plane tab
  // drives the owner's tracker, which writes into the owner's PTY child.
  "collab:share",
  "collab:stop",
  "collab:link",
  // A dispatched session's summary is rendered by its owner (issue #899);
  // the fleet status tool reads it through the join.
  "fleet:sessionSummary",
  // A joined remote-instance tab now carries its own live call (#968): its
  // spoken turns and recordings belong to the owner's lineage dir.
  "liveTranscript:append",
  "liveTranscript:read",
  "liveAudio:list",
  "liveAudio:read",
  // Experimental /swarm orchestration (ADR-0103, #1492): tab-routed to the swarm's owning desktop host.
  "swarm:start",
  "swarm:get",
  "swarm:posts",
  "swarm:setMemberModel",
  "swarm:removeMember",
  "swarm:messageMember",
  "swarm:steer",
  "swarm:activity",
  "swarm:stop",
  "swarm:resume",
  "swarm:pause",
  "swarm:abortMember",
  "swarm:unpauseMember",
  // Experimental linked plan-to-build review loop (issue #1690): tab-routed by plannerTabId (start/seeded) or builderTabId/plannerTabId (pause/trigger).
  "plan-review:start",
  "plan-review:seeded",
  "plan-review:pause",
  "plan-review:trigger",
]);

/** Notify channels whose first argument is the owning tabId. */
export const TAB_ROUTED_NOTIFIES: ReadonlySet<string> = new Set<string>([
  "pty:write",
  "pty:resize",
  "shell:kill",
  "shell:write",
  "shell:resize",
  "rpc:send",
  "stall:cap",
  "browser-pane:subscribe",
  "browser-pane:resize",
  "browser-pane:input",
  "browser-pane:navigate",
  "browser-pane:set-open",
  "device-pane:subscribe",
  "device-pane:input",
  "device-pane:set-open",
]);

/** Project-scoped channels the renderer may address to a joined instance through the proxy. */
const PROJECT_PROXY_CHANNELS: readonly string[] = [
  "state:get",
  "project:add",
  "project:remove",
  "project:setDefaultModel",
  "project:setDefaultAdvisorModel",
  "project:setBrowserClock",
  "project:setWorkspacePolicy",
  "project:setLastFinishOutcome",
  "project:setWorktreeSetup",
  "project:setSwarmModels",
  "project:setMcpServerOverride",
  "project:setHostToolOverride",
  "project:setKnowledgeHome",
  "project:setIcon",
  "project:getSubagentModels",
  "project:setSubagentModel",
  "dir:browse",
  "session:spawn",
  "advisor:defaults",
  "title:generate",
  "title:retitle",
  "branch:nameSuggest",
  "branch:diff",
  "branch:diffStat",
  "host:stats",
  "branch:fileLines",
  "branch:list",
  "branch:checkout",
  "branch:pull",
  // A remote-instance session pushes and links its own host's branches (#414,
  // routed by instanceId the same way pull already is, issue #416).
  "branch:push",
  "branch:prUrl",
  "branch:mergeDestination",
  "branch:mergeStatus",
  "branch:mergeBack",
  "branch:create",
  "mcp:list",
  "mcp:setEnabled",
  "capabilities:scoped",
  "capabilities:scoped:set",
  "watchdog:roster",
  "watchdog:roster:set",
  // Council graduated from experimental; the roster rides the same owner-registry model as watchdog.
  "council:roster",
  "council:roster:set",
  "project-files:list",
  "project-files:read",
  "project-files:write",
  "project-files:exists",
  "project-files:readBytes",
  "file-mentions:resolve",
  // The Lab reads a joined instance's experiments from that instance's own
  // autoresearch DBs (issue #559); the DB and run logs live on the owning host.
  "autoresearch:overview",
  "autoresearch:experiment",
  "autoresearch:runLog",
];

/**
 * Every channel the main-process proxy forwards to a joined instance. Anything
 * else — settings, window, host-local opens, updates, remote access, providers,
 * diagnostics, the instance's own remote-instance channels — is refused.
 *
 * The #888 bundle-transfer channels are proxied by design: session pack/
 * ingest chunks and the two auth bundle verbs run on whichever host owns the
 * files, addressed with `backendFor(instanceId)`. Auth orchestration
 * (`auth:carry-*`, save/pick/import-file) and `session:mark-moved` stay off
 * this list — they run only in the acting app's main. None of these is
 * tab-scoped or project-scoped, so they join the union directly.
 */
export const REMOTE_PROXY_CHANNELS: ReadonlySet<string> = new Set<string>([
  ...TAB_ROUTED_REQUESTS,
  ...TAB_ROUTED_NOTIFIES,
  ...PROJECT_PROXY_CHANNELS,
  // Only source verification crosses to the owner. The sharing host owns discussions.
  "session:resolveReviewSources",
  // The remote's favorite model list follows the owning instance (issue #440):
  // a remote palette toggles the remote's own favorites, never host state.
  // Instance-scoped rather than project-scoped, so it rides here directly.
  "favorites:toggle",
  // The Knowledge tab of a joined project lists that host's vault names (#759); names only, no path, and no other vault:* channel crosses.
  "vault:names",
  // Cross-session stats and collection follow the owning instance (#1083):
  // every client observes that host's source and single shared collector.
  "stats:overview",
  "stats:sync",
  "stats:syncStatus",
  // Fleet placement reads each member's resources and projects (issue #899).
  // fleet:dispatch / fleet:machines orchestrate in the acting app's main and
  // never reach a joined instance.
  "fleet:hostReport",
  // Fleet exec ladder (issue #901, ADR-0062): the bounded command channel, the
  // rung-3 project verbs, the rung probe, and the raise ceremony are proxied —
  // every enforcement decision lands in the OWNER's handler, never here. The
  // local orchestration (fleet:machines / fleet:dispatch / fleet:grantSet /
  // fleet:audit, the settings channels) stays off this list. Detached exec and
  // Provider key rollout (issue #905, ADR-0065) join it the same way: the
  // owner checks Full control; key values cross main-to-main only, and the
  // local fleet:rolloutProviderKeys orchestration stays off this list. Fleet
  // remote version update follows the same split: fleet:updateMember and
  // fleet:updatePoll are proxied; the local fleet:updateMachine is not. Fleet
  // send (#959), finish (#978), stop (#1164) and settle (#1165) are proxied
  // too; the owner re-checks the requester and rung. Project copy's file write (#992) is proxied and
  // main-to-main; its local fleet:copyProject / fleet:projectCopyPreview
  // orchestration stays off this list. Fleet terminal (#991, ADR-0084): the
  // member legs — open, renew, end, write, size — are proxied and the owner
  // checks the Terminal rung; the local fleet:terminalStart / Close / Input /
  // Resize stay off this list.
  "fleet:exec",
  "fleet:projectManage",
  "fleet:projectFiles",
  "fleet:grantRung",
  "fleet:grantRaise",
  "fleet:execDetach",
  "fleet:execPoll",
  "fleet:providerKeys",
  "fleet:updateMember",
  "fleet:updatePoll",
  "fleet:send",
  "fleet:finish",
  "fleet:stop",
  "fleet:settle",
  "fleet:terminalOpen",
  "fleet:terminalRenew",
  "fleet:terminalEnd",
  "fleet:terminalWrite",
  "fleet:terminalSize",
  // Fleet git-bundle sync (Phase 6): the 7 member-side git bundle channels are
  // proxied and owner-enforced; local orchestration (`fleet:pullBranch`) stays
  // off this list.
  "fleet:gitHasCommit",
  "fleet:gitBundlePushStart",
  "fleet:gitBundlePushChunk",
  "fleet:gitBundlePushFinish",
  "fleet:gitBundlePullStart",
  "fleet:gitBundlePullChunk",
  "fleet:gitBundlePullAbort",
  // Session migration (#888): the pack legs run on the source host, the
  // ingest legs on the target; every chunk frame is base64 under the socket's
  // MAX_PAYLOAD. Transcript bytes may ride the renderer (already visible
  // there); credential bundles transit main-to-main only.
  "session:pack-start",
  "session:pack-chunk",
  "session:pack-abort",
  "session:ingest-start",
  "session:ingest-push",
  "session:ingest-finish",
  "session:ingest-abort",
  // Session handoff (issue #1858): source/target host legs are proxied;
  // session:continueOnHost, session:handoffPreview, and session:handoffProgress
  // stay acting-app-local.
  "session:handoff-info",
  "session:handoff-stop",
  "session:handoff-git-open",
  "session:handoff-preflight",
  "session:handoff-git-cleanup",
  "session:handoff-finish",
  "session:handoff-mark-moved",
  "auth:export-bundle",
  "auth:import-bundle",
  // Human operator requests only. Enablement is local; machine work has its
  // own authenticated transport and must never pass through this proxy.
  "agents:get",
  "agents:command",
  // Routines (ADR-0100 §8 amendment, issue #1306): view, edit, control, and
  // execute routines on a joined instance. Every routine, schedule, tool
  // catalog, and run stays owned by the target host; settings:setRoutinesEnabled
  // and settings:setRoutineSpendDefaults stay host-local (off this list).
  "routines:getState",
  "routines:create",
  "routines:update",
  "routines:remove",
  "routines:runNow",
  "routines:stopRun",
  "routines:testScript",
  "routines:dryRun",
  "routines:toolCatalog",
  // RoutineEditor model picker reads the owning host's chat model catalog.
  "models:readChat",
  // Cross-host /swarm worker lifecycle and tool relay (Phase 8): proxied to the
  // worker's owning host; worker tool calls ride swarm:workerToolCall directly
  // to the coordinator's RemoteInstanceManager callback (never in REMOTE_TAB_EVENTS).
  "swarm:workerPark",
  "swarm:workerResume",
  "swarm:workerSend",
  "swarm:workerToolReply",
]);

/** Events a joined instance emits that are mirrored to local sinks unchanged. */
export const REMOTE_TAB_EVENTS: ReadonlySet<string> = new Set<string>([
  "pty:data",
  "pty:exit",
  "rpc:frame",
  "session:hibernated",
  "session:autoSettled",
  "shell:data",
  "shell:exit",
  "browser-pane:frame",
  "browser-pane:state",
  "device-pane:frame",
  "device-pane:state",
  "collab:changed",
  "worktree:setupState",
]);
