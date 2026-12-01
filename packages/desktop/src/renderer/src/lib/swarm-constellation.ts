import type { SwarmMember, SwarmPost } from "@omp-ui/core/types";
import { memberPhase, type SwarmMemberPhase } from "./swarm-stage";

export const YOU_NODE_KEY = "you" as const;
export type ConstellationBubbleMode = "latest" | "recent" | "hover";

export interface ConstellationNode {
  key: string; // memberId or "you"
  isYou: boolean;
  handle: string;
  role: SwarmMember["role"] | "human";
  phase: SwarmMemberPhase | "you";
  member: SwarmMember | null;
}

export interface ConstellationEdge {
  key: string; // sorted `${a}::${b}`
  a: string;
  b: string;
  count: number;
  abCount: number;
  baCount: number;
  lastPost: SwarmPost;
  lastFrom: string;
  lastTo: string;
  isSteer: boolean;
}

export interface NodePosition {
  x: number;
  y: number;
  r: number;
}

export interface NormalizedPin {
  nx: number; // 0..1 fraction of canvas width
  ny: number; // 0..1 fraction of canvas height
}

export interface EdgeGeometry {
  dAB: string;
  dBA: string;
  midX: number;
  midY: number;
  tangAngle: number;
}

export interface PlacedBubble {
  speakerKey: string;
  post: SwarmPost;
  fresh: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  anchorX: number; // point on speaker outer bezel
  anchorY: number;
  targetX: number; // nearest point on bubble perimeter
  targetY: number;
}

export interface PlaceSpeechBubblesInput {
  posts: readonly SwarmPost[];
  positions: ReadonlyMap<string, NodePosition>;
  edgeGeoms: ReadonlyMap<string, EdgeGeometry>;
  width: number;
  height: number;
  cx: number;
  cy: number;
  mode: ConstellationBubbleMode;
  hoveredNodeKey: string | null;
  dragging: boolean;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function constellationPairKey(a: string, b: string): string {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

export function constellationPostPreview(body: string, maxChars = 96): string {
  const flat = body
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function constellationNodes(
  members: readonly SwarmMember[],
  posts: readonly SwarmPost[],
  pendingApprovalTabIds: readonly string[],
): ConstellationNode[] {
  const nodes: ConstellationNode[] = [];
  if (posts.some((p) => p.fromMemberId === null)) {
    nodes.push({
      key: YOU_NODE_KEY,
      isYou: true,
      handle: "You",
      role: "human",
      phase: "you",
      member: null,
    });
  }
  for (const member of members) {
    nodes.push({
      key: member.memberId,
      isYou: false,
      handle: member.handle,
      role: member.role,
      phase: memberPhase(member, pendingApprovalTabIds),
      member,
    });
  }
  return nodes;
}

export function constellationEdges(
  posts: readonly SwarmPost[],
  validNodeKeys: ReadonlySet<string>,
): ConstellationEdge[] {
  const map = new Map<string, ConstellationEdge>();

  for (const post of posts) {
    const fromKey = post.fromMemberId ?? YOU_NODE_KEY;
    if (!validNodeKeys.has(fromKey)) continue;

    const seenRecipients = new Set<string>();
    for (const toId of post.resolvedMemberIds) {
      if (toId === fromKey || !validNodeKeys.has(toId) || seenRecipients.has(toId)) continue;
      seenRecipients.add(toId);

      const a = fromKey < toId ? fromKey : toId;
      const b = fromKey < toId ? toId : fromKey;
      const key = `${a}::${b}`;
      const isAB = fromKey === a;

      const existing = map.get(key);
      if (existing === undefined) {
        map.set(key, {
          key,
          a,
          b,
          count: 1,
          abCount: isAB ? 1 : 0,
          baCount: isAB ? 0 : 1,
          lastPost: post,
          lastFrom: fromKey,
          lastTo: toId,
          isSteer: a === YOU_NODE_KEY || b === YOU_NODE_KEY,
        });
      } else {
        existing.count += 1;
        if (isAB) existing.abCount += 1;
        else existing.baCount += 1;
        if (post.seq >= existing.lastPost.seq) {
          existing.lastPost = post;
          existing.lastFrom = fromKey;
          existing.lastTo = toId;
        }
      }
    }
  }

  return [...map.values()].sort((x, y) => x.key.localeCompare(y.key));
}

export function clampNodePosition(
  x: number,
  y: number,
  r: number,
  width: number,
  height: number,
): { x: number; y: number } {
  const minX = r + 24;
  const maxX = width - r - 24;
  const minY = r + 44;
  const maxY = height - r - 62;
  return {
    x: minX > maxX ? width / 2 : Math.max(minX, Math.min(maxX, x)),
    y: minY > maxY ? height / 2 : Math.max(minY, Math.min(maxY, y)),
  };
}

export function layoutConstellationNodes(
  nodes: readonly ConstellationNode[],
  width: number,
  height: number,
  pinned?: ReadonlyMap<string, NormalizedPin>,
): Map<string, NodePosition> {
  const positions = new Map<string, NodePosition>();
  if (nodes.length === 0) return positions;

  const compact = width < 540 || height < 420;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const rx = Math.min(width * (compact ? 0.34 : 0.33), compact ? 166 : 212);
  const ry = Math.min(height * (compact ? 0.33 : 0.34), compact ? 122 : 162);

  const coordR = compact ? 22 : 26;
  const verifierR = compact ? 20 : 23;
  const workerR = compact ? 17 : 20;
  const youR = compact ? 17 : 19;

  const youNode = nodes.find((n) => n.isYou) ?? null;
  const coordinator = nodes.find((n) => n.role === "coordinator") ?? null;
  const verifiers = nodes.filter((n) => n.role === "verifier");
  const activeWorkers = nodes.filter((n) => n.role === "worker" && n.phase !== "retired");
  const retiredWorkers = nodes.filter((n) => n.role === "worker" && n.phase === "retired");
  const extraCoords = nodes.filter((n) => n.role === "coordinator" && n !== coordinator);

  const orbitals = [...verifiers, ...activeWorkers, ...retiredWorkers, ...extraCoords];

  const assign = (key: string, defaultX: number, defaultY: number, r: number) => {
    const pin = pinned?.get(key);
    const rawX = pin !== undefined ? pin.nx * width : defaultX;
    const rawY = pin !== undefined ? pin.ny * height : defaultY;
    const clamped = clampNodePosition(rawX, rawY, r, width, height);
    positions.set(key, { x: clamped.x, y: clamped.y, r });
  };

  if (coordinator !== null) {
    assign(coordinator.key, cx, cy, coordR);
  }

  const orbitalCount = orbitals.length;
  const startDeg = verifiers.length > 0 ? 38 : 0;
  const stepDeg = orbitalCount > 0 ? -360 / orbitalCount : 0;

  for (let i = 0; i < orbitalCount; i++) {
    const node = orbitals[i]!;
    const angleRad = ((startDeg + i * stepDeg) * Math.PI) / 180;
    const r =
      node.role === "verifier"
        ? verifierR
        : node.role === "coordinator"
          ? coordR
          : workerR;
    const x = cx + Math.cos(angleRad) * rx;
    const y = cy + Math.sin(angleRad) * ry;
    assign(node.key, x, y, r);
  }

  if (youNode !== null) {
    const youRad = (-144 * Math.PI) / 180;
    const defaultX = Math.max(46, cx + Math.cos(youRad) * rx * 1.18);
    const defaultY = Math.max(54, cy + Math.sin(youRad) * ry * 1.12);
    assign(youNode.key, defaultX, defaultY, youR);
  }

  return positions;
}

export function computeClippedEdge(
  pA: NodePosition,
  pB: NodePosition,
  cx: number,
  cy: number,
  isHub: boolean,
): EdgeGeometry {
  const dx = pB.x - pA.x;
  const dy = pB.y - pA.y;
  const dist = Math.hypot(dx, dy);

  if (dist < 1e-3) {
    const x = pA.x.toFixed(1);
    const y = pA.y.toFixed(1);
    const d = `M ${x} ${y} Q ${x} ${y} ${x} ${y}`;
    return { dAB: d, dBA: d, midX: pA.x, midY: pA.y, tangAngle: 0 };
  }

  const mx = (pA.x + pB.x) * 0.5;
  const my = (pA.y + pB.y) * 0.5;
  let nx = -dy / dist;
  let ny = dx / dist;

  let bow: number;
  if (isHub) {
    bow = Math.min(18, dist * 0.08);
  } else {
    const outX = mx - cx;
    const outY = my - cy;
    if (outX * nx + outY * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    bow = Math.min(44, dist * 0.22);
  }

  const ctrlX = mx + nx * bow;
  const ctrlY = my + ny * bow;

  const ax = ctrlX - pA.x;
  const ay = ctrlY - pA.y;
  const al = Math.hypot(ax, ay) || 1;
  const clipA = Math.min(pA.r + 5.5, dist * 0.45);
  const sx = pA.x + (ax / al) * clipA;
  const sy = pA.y + (ay / al) * clipA;

  const bx = ctrlX - pB.x;
  const by = ctrlY - pB.y;
  const bl = Math.hypot(bx, by) || 1;
  const clipB = Math.min(pB.r + 5.5, dist * 0.45);
  const ex = pB.x + (bx / bl) * clipB;
  const ey = pB.y + (by / bl) * clipB;

  const midX = 0.25 * sx + 0.5 * ctrlX + 0.25 * ex;
  const midY = 0.25 * sy + 0.5 * ctrlY + 0.25 * ey;
  const tangAngle = Math.atan2(ey - sy, ex - sx);

  return {
    dAB: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
    dBA: `M ${ex.toFixed(1)} ${ey.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${sx.toFixed(1)} ${sy.toFixed(1)}`,
    midX,
    midY,
    tangAngle,
  };
}

function overlapArea(a: Rect, b: Rect): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  if (xOverlap === 0) return 0;
  const yOverlap = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

export function placeSpeechBubbles({
  posts,
  positions,
  edgeGeoms,
  width,
  height,
  cx,
  cy,
  mode,
  hoveredNodeKey,
  dragging,
}: PlaceSpeechBubblesInput): PlacedBubble[] {
  if (posts.length === 0 || positions.size === 0 || width < 80 || height < 96) {
    return [];
  }

  let maxSeq = -1;
  const latestBySpeaker = new Map<string, SwarmPost>();
  for (const post of posts) {
    if (post.seq > maxSeq) maxSeq = post.seq;
    const speakerKey = post.fromMemberId ?? YOU_NODE_KEY;
    if (!positions.has(speakerKey)) continue;
    const prev = latestBySpeaker.get(speakerKey);
    if (prev === undefined || post.seq > prev.seq) {
      latestBySpeaker.set(speakerKey, post);
    }
  }

  if (latestBySpeaker.size === 0) return [];

  const hoveredHasPost =
    hoveredNodeKey !== null && !dragging && latestBySpeaker.has(hoveredNodeKey);
  const hoveredCount = hoveredHasPost ? 1 : 0;
  const maxBubbles =
    mode === "hover" ? hoveredCount : mode === "latest" ? 1 : width < 540 ? 2 : 3;

  if (maxBubbles <= 0) return [];

  const sortedSpeakers = [...latestBySpeaker.entries()].sort(
    (a, b) => b[1].seq - a[1].seq,
  );

  const selected: Array<{ speakerKey: string; post: SwarmPost }> = [];
  if (hoveredHasPost && hoveredNodeKey !== null) {
    selected.push({
      speakerKey: hoveredNodeKey,
      post: latestBySpeaker.get(hoveredNodeKey)!,
    });
  }
  for (const [speakerKey, post] of sortedSpeakers) {
    if (selected.length >= maxBubbles) break;
    if (selected.some((item) => item.speakerKey === speakerKey)) continue;
    selected.push({ speakerKey, post });
  }
  const obstacles: Rect[] = [
    { x: 0, y: 0, w: width, h: 38 },
    { x: 0, y: Math.max(0, height - 34), w: Math.min(width, 340), h: 34 },
  ];

  for (const pos of positions.values()) {
    const pad = pos.r + 10;
    obstacles.push({
      x: pos.x - pad,
      y: pos.y - pad,
      w: pad * 2,
      h: pad * 2,
    });
    obstacles.push({
      x: pos.x - 76,
      y: pos.y + pos.r + 2,
      w: 152,
      h: 34,
    });
  }

  const placed: PlacedBubble[] = [];
  const bw =
    width < 420
      ? Math.min(168, Math.max(112, Math.min(width - 24, Math.round(width * 0.38))))
      : Math.min(204, Math.max(120, Math.min(width - 24, Math.round(width * 0.3))));
  const minX = 12;
  const maxX = Math.max(minX, width - bw - 12);

  for (const { speakerKey, post } of selected) {
    const pos = positions.get(speakerKey);
    if (pos === undefined) continue;

    const preview = constellationPostPreview(post.body, 88);
    const bh = Math.min(
      Math.max(40, height - 80),
      preview.length > 38 ? 58 : 44,
    );
    const minY = 40;
    const maxY = Math.max(minY, height - bh - 38);

    const gap = pos.r + 16;
    const diag = gap * 0.78;
    const candidates: Array<{ x: number; y: number }> = [
      { x: pos.x - gap - bw, y: pos.y - bh * 0.5 }, // W
      { x: pos.x + gap, y: pos.y - bh * 0.5 }, // E
      { x: pos.x - bw * 0.5, y: pos.y - gap - bh }, // N
      { x: pos.x - diag - bw, y: pos.y - diag - bh }, // NW
      { x: pos.x + diag, y: pos.y - diag - bh }, // NE
      { x: pos.x - diag - bw, y: pos.y + diag }, // SW
      { x: pos.x + diag, y: pos.y + diag }, // SE
      { x: pos.x - bw * 0.5, y: pos.y + gap + 36 }, // S (clears label)
    ];

    const radOutX = pos.x - cx;
    const radOutY = pos.y - cy;
    const radOutLen = Math.hypot(radOutX, radOutY);

    let bestScore = Number.POSITIVE_INFINITY;
    let bestX = Math.max(minX, Math.min(maxX, candidates[0]!.x));
    let bestY = Math.max(minY, Math.min(maxY, candidates[0]!.y));

    for (const cand of candidates) {
      const x = Math.max(minX, Math.min(maxX, cand.x));
      const y = Math.max(minY, Math.min(maxY, cand.y));
      const clampShift = Math.hypot(x - cand.x, y - cand.y);
      const box: Rect = { x, y, w: bw, h: bh };

      let obsOverlap = 0;
      for (const obs of obstacles) {
        obsOverlap += overlapArea(box, obs);
      }

      let edgePenalty = 0;
      for (const eg of edgeGeoms.values()) {
        if (
          eg.midX >= x - 6 &&
          eg.midX <= x + bw + 6 &&
          eg.midY >= y - 6 &&
          eg.midY <= y + bh + 6
        ) {
          edgePenalty += 260;
        }
      }

      let radialPenalty = 0;
      if (radOutLen > 4) {
        const toBoxX = x + bw * 0.5 - pos.x;
        const toBoxY = y + bh * 0.5 - pos.y;
        const toBoxLen = Math.hypot(toBoxX, toBoxY) || 1;
        const dot =
          (toBoxX / toBoxLen) * (radOutX / radOutLen) +
          (toBoxY / toBoxLen) * (radOutY / radOutLen);
        radialPenalty = (1 - dot) * 18;
      }

      const score = clampShift * 20 + obsOverlap * 24 + edgePenalty + radialPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestX = x;
        bestY = y;
      }
    }

    // Nearest point on bubble perimeter to speaker center.
    let targetX = Math.max(bestX, Math.min(bestX + bw, pos.x));
    let targetY = Math.max(bestY, Math.min(bestY + bh, pos.y));
    if (
      pos.x > bestX &&
      pos.x < bestX + bw &&
      pos.y > bestY &&
      pos.y < bestY + bh
    ) {
      const dLeft = pos.x - bestX;
      const dRight = bestX + bw - pos.x;
      const dTop = pos.y - bestY;
      const dBottom = bestY + bh - pos.y;
      const minD = Math.min(dLeft, dRight, dTop, dBottom);
      if (minD === dLeft) targetX = bestX;
      else if (minD === dRight) targetX = bestX + bw;
      else if (minD === dTop) targetY = bestY;
      else targetY = bestY + bh;
    }

    const vx = targetX - pos.x;
    const vy = targetY - pos.y;
    const vl = Math.hypot(vx, vy) || 1;
    const anchorX = pos.x + (vx / vl) * (pos.r + 3.5);
    const anchorY = pos.y + (vy / vl) * (pos.r + 3.5);

    placed.push({
      speakerKey,
      post,
      fresh: post.seq === maxSeq,
      x: bestX,
      y: bestY,
      w: bw,
      h: bh,
      anchorX,
      anchorY,
      targetX,
      targetY,
    });

    obstacles.push({ x: bestX - 8, y: bestY - 8, w: bw + 16, h: bh + 16 });
  }

  return placed;
}
