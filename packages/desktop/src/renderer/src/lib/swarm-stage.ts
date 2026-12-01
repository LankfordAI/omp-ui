import type {
  SwarmActivityEntry,
  SwarmMember,
  SwarmPost,
  SwarmStatus,
} from "@omp-ui/core/types";

export type SwarmMemberPhase = "needs-you" | "working" | "standing-by" | "paused" | "retired";

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
] as const;

function countWord(n: number): string {
  return NUMBER_WORDS[n] ?? String(n);
}

function capitalize(word: string): string {
  return word.length > 0 ? word[0]!.toUpperCase() + word.slice(1) : word;
}

export function memberPhase(
  member: SwarmMember,
  pendingApprovalTabIds: readonly string[],
): SwarmMemberPhase {
  if (member.state === "retired") return "retired";
  if (member.state === "paused") return "paused";
  if (pendingApprovalTabIds.includes(member.tabId)) return "needs-you";
  if (member.state === "booting" || member.state === "active") return "working";
  return "standing-by";
}

export function swarmHeadline(input: {
  status: SwarmStatus;
  pauseReason: string | null;
  members: readonly SwarmMember[];
  pendingApprovalTabIds: readonly string[];
}): string {
  if (input.status === "closed") return "Swarm closed.";
  if (input.status === "paused") {
    const reason = input.pauseReason?.trim();
    return reason ? `Paused. ${reason}` : "Paused.";
  }

  let w = 0;
  let s = 0;
  let n = 0;
  let p = 0;
  for (const member of input.members) {
    const phase = memberPhase(member, input.pendingApprovalTabIds);
    if (phase === "working") w++;
    else if (phase === "standing-by") s++;
    else if (phase === "needs-you") n++;
    else if (phase === "paused") p++;
  }

  let sentence: string;
  if (w > 0) {
    const lead = w === 1 ? "One agent is working" : `${capitalize(countWord(w))} agents are working`;
    const stand = s > 0 ? `, ${countWord(s)} standing by` : "";
    sentence = `${lead}${stand}.`;
  } else if (s > 0 && n === 0 && p === 0) {
    sentence = "Everyone is standing by.";
  } else if (s > 0) {
    sentence = `No agent is working, ${countWord(s)} standing by.`;
  } else {
    sentence = "No agent is working.";
  }

  if (n > 0) {
    sentence += n === 1 ? " One needs you." : ` ${capitalize(countWord(n))} need you.`;
  }
  if (p > 0) {
    sentence += p === 1 ? " One is paused." : ` ${capitalize(countWord(p))} are paused.`;
  }

  return sentence;
}

export function isSwarmMilestone(post: SwarmPost, members: readonly SwarmMember[]): boolean {
  if (post.kind === "system" || post.kind === "user-steer") return true;
  if (post.to.includes("all")) return true;
  if (post.fromMemberId !== null) {
    const sender = members.find((m) => m.memberId === post.fromMemberId);
    if (sender?.role === "verifier") return true;
  }
  for (const id of post.resolvedMemberIds) {
    const recipient = members.find((m) => m.memberId === id);
    if (recipient?.role === "coordinator") return true;
  }
  return false;
}

export function latestActivityByMember(
  activity: readonly SwarmActivityEntry[],
): Map<string, SwarmActivityEntry> {
  const latest = new Map<string, SwarmActivityEntry>();
  for (const entry of activity) {
    const prev = latest.get(entry.memberId);
    if (prev === undefined || entry.seq > prev.seq) {
      latest.set(entry.memberId, entry);
    }
  }
  return latest;
}

export type LaneKind = "working" | "booting" | "standing-by" | "needs-you" | "paused";

export interface LaneSegment {
  startMs: number;
  endMs: number;
  kind: LaneKind;
  label: string;
}

export function laneSegments(
  activity: readonly SwarmActivityEntry[],
  memberId: string,
  endMs: number,
): LaneSegment[] {
  const mine = activity.filter((e) => e.memberId === memberId);
  const segments: LaneSegment[] = [];
  for (let i = 0; i < mine.length; i++) {
    const entry = mine[i]!;
    const rawEnd = i + 1 < mine.length ? mine[i + 1]!.atMs : endMs;
    const clampedEnd = Math.min(rawEnd, endMs);
    if (entry.state === "retired") continue;
    if (clampedEnd <= entry.atMs) continue;
    const kind: LaneKind = entry.awaitingHuman
      ? "needs-you"
      : entry.state === "active"
        ? "working"
        : entry.state === "booting"
          ? "booting"
          : entry.state === "waiting"
            ? "standing-by"
            : "paused";
    segments.push({
      startMs: entry.atMs,
      endMs: clampedEnd,
      kind,
      label: entry.label,
    });
  }
  return segments;
}

export function elapsedLabel(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}
