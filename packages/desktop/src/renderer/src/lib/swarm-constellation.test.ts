import { describe, expect, it } from "vitest";
import type { SwarmMember, SwarmPost } from "@omp-ui/core/types";
import {
  clampNodePosition,
  computeClippedEdge,
  constellationEdges,
  constellationNodes,
  constellationPairKey,
  layoutConstellationNodes,
  placeSpeechBubbles,
  YOU_NODE_KEY,
  type EdgeGeometry,
  type NormalizedPin,
} from "./swarm-constellation";

function makeMember(patch: Partial<SwarmMember> = {}): SwarmMember {
  return {
    memberId: "m-1",
    handle: "worker-1",
    group: null,
    role: "worker",
    tabId: "tab-1",
    sessionId: "s-1",
    workspace: "worktree",
    worktreeBranch: "swarm/worker-1",
    worktreePath: "/tmp/wt",
    model: "anthropic/claude-opus-5",
    thinkingLevel: null,
    state: "active",
    pauseReason: null,
    resetsAtMs: null,
    briefPostSeq: 1,
    lastReadSeq: 1,
    deliveredSeq: 1,
    lastPostSeq: 0,
    wakeCount: 0,
    lastActivityMs: 1_000,
    retiredAtMs: null,
    ...patch,
  };
}

function makePost(patch: Partial<SwarmPost> = {}): SwarmPost {
  return {
    seq: 1,
    postId: "p-1",
    fromMemberId: "m-coord",
    fromHandle: "coordinator",
    to: ["worker-1"],
    resolvedMemberIds: ["m-1"],
    kind: "message",
    body: "Check parser edge cases",
    createdAtMs: 1_000,
    ...patch,
  };
}

describe("constellationNodes", () => {
  const coord = makeMember({
    memberId: "m-coord",
    handle: "coordinator",
    role: "coordinator",
    tabId: "tab-coord",
  });
  const worker = makeMember({
    memberId: "m-w1",
    handle: "worker-1",
    tabId: "tab-w1",
    state: "active",
  });
  const retired = makeMember({
    memberId: "m-w2",
    handle: "worker-2",
    tabId: "tab-w2",
    state: "retired",
  });

  it("omits You station when no post originates from fromMemberId === null", () => {
    const nodes = constellationNodes(
      [coord, worker, retired],
      [makePost({ fromMemberId: "m-coord", resolvedMemberIds: ["m-w1"] })],
      ["tab-w1"],
    );
    expect(nodes.some((n) => n.key === YOU_NODE_KEY)).toBe(false);
    expect(nodes.map((n) => [n.key, n.phase])).toEqual([
      ["m-coord", "working"],
      ["m-w1", "needs-you"],
      ["m-w2", "retired"],
    ]);
  });

  it("prepends You station when any post has fromMemberId === null", () => {
    const nodes = constellationNodes(
      [coord, worker],
      [makePost({ fromMemberId: null, fromHandle: "user", resolvedMemberIds: ["m-coord"] })],
      [],
    );
    expect(nodes[0]).toMatchObject({
      key: YOU_NODE_KEY,
      isYou: true,
      role: "human",
      phase: "you",
    });
  });
});

describe("constellationEdges", () => {
  const valid = new Set([YOU_NODE_KEY, "m-coord", "m-w1", "m-w2"]);

  it("folds bidirectional traffic, skips self-loops and unknown ids, and fans multi-recipient posts", () => {
    const posts: SwarmPost[] = [
      makePost({
        seq: 1,
        fromMemberId: null,
        fromHandle: "user",
        to: ["coordinator"],
        resolvedMemberIds: ["m-coord"],
        kind: "user-steer",
      }),
      makePost({
        seq: 2,
        fromMemberId: "m-coord",
        to: ["all"],
        resolvedMemberIds: ["m-coord", "m-w1", "m-w2", "m-w1", "m-ghost"],
      }),
      makePost({
        seq: 3,
        fromMemberId: "m-w1",
        to: ["coordinator"],
        resolvedMemberIds: ["m-coord"],
      }),
    ];

    const edges = constellationEdges(posts, valid);
    expect(edges).toHaveLength(3);

    const steer = edges.find((e) => e.key === constellationPairKey(YOU_NODE_KEY, "m-coord"))!;
    expect(steer).toMatchObject({
      count: 1,
      isSteer: true,
      lastFrom: YOU_NODE_KEY,
      lastTo: "m-coord",
    });

    const coordW1 = edges.find((e) => e.key === constellationPairKey("m-coord", "m-w1"))!;
    expect(coordW1).toMatchObject({
      a: "m-coord",
      b: "m-w1",
      count: 2,
      abCount: 1,
      baCount: 1,
      lastFrom: "m-w1",
      lastTo: "m-coord",
      isSteer: false,
    });
    expect(coordW1.lastPost.seq).toBe(3);

    const coordW2 = edges.find((e) => e.key === constellationPairKey("m-coord", "m-w2"))!;
    expect(coordW2).toMatchObject({ count: 1, abCount: 1, baCount: 0 });
  });
});

describe("layoutConstellationNodes & clampNodePosition", () => {
  it("places single coordinator at canvas center without NaN", () => {
    const nodes = constellationNodes(
      [makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator" })],
      [],
      [],
    );
    const pos = layoutConstellationNodes(nodes, 640, 440);
    const c = pos.get("m-coord")!;
    expect(c.x).toBe(320);
    expect(c.y).toBe(220);
    expect(c.r).toBe(26);
  });

  it("spaces 2-, 5-, and 8-member swarms uniformly around coordinator with verifier at +38deg", () => {
    for (const totalMembers of [2, 5, 8]) {
      const members: SwarmMember[] = [
        makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator" }),
        makeMember({ memberId: "m-ver", handle: "verifier", role: "verifier" }),
      ];
      for (let i = 2; i < totalMembers; i++) {
        members.push(
          makeMember({
            memberId: `m-w${i}`,
            handle: `worker-${i}`,
            state: i === totalMembers - 1 && totalMembers === 8 ? "retired" : "active",
          }),
        );
      }
      const posts = [
        makePost({ fromMemberId: null, fromHandle: "user", resolvedMemberIds: ["m-coord"] }),
      ];
      const nodes = constellationNodes(members, posts, []);
      const pos = layoutConstellationNodes(nodes, 720, 480);

      const cx = 360;
      const cy = 240;
      expect(pos.get("m-coord")).toMatchObject({ x: cx, y: cy, r: 26 });

      // Verifier starts at +38 deg -> lower-right quadrant
      const ver = pos.get("m-ver")!;
      expect(ver.x).toBeGreaterThan(cx);
      expect(ver.y).toBeGreaterThan(cy);

      // You station is exterior upper-left and clamped >= (46, 54)
      const you = pos.get(YOU_NODE_KEY)!;
      expect(you.x).toBeGreaterThanOrEqual(46);
      expect(you.y).toBeGreaterThanOrEqual(54);
      expect(you.x).toBeLessThan(cx);
      expect(you.y).toBeLessThan(cy);

      // Orbital angular spacing matches 360 / (totalMembers - 1)
      const orbitals = members.filter((m) => m.role !== "coordinator");
      if (orbitals.length > 1) {
        const expectedStep = (2 * Math.PI) / orbitals.length;
        const rx = Math.min(720 * 0.33, 212);
        const ry = Math.min(480 * 0.34, 162);
        const angles = orbitals.map((m) => {
          const p = pos.get(m.memberId)!;
          return Math.atan2((p.y - cy) / ry, (p.x - cx) / rx);
        });
        for (let i = 1; i < angles.length; i++) {
          let delta = angles[i - 1]! - angles[i]!;
          while (delta < 0) delta += 2 * Math.PI;
          while (delta > 2 * Math.PI) delta -= 2 * Math.PI;
          expect(delta).toBeCloseTo(expectedStep, 2);
        }
      }
    }
  });

  it("re-clamps normalized pinned coordinates safely across container resize", () => {
    const members = [
      makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator" }),
      makeMember({ memberId: "m-w1", handle: "worker-1" }),
    ];
    const nodes = constellationNodes(members, [], []);
    const pinned = new Map<string, NormalizedPin>([
      ["m-w1", { nx: 0.99, ny: 0.99 }],
      ["m-coord", { nx: 0.01, ny: 0.01 }],
    ]);

    const narrow = layoutConstellationNodes(nodes, 360, 260, pinned);
    const w1 = narrow.get("m-w1")!;
    const coord = narrow.get("m-coord")!;

    expect(w1.r).toBe(17); // compact radius
    expect(w1.x).toBeLessThanOrEqual(360 - w1.r - 24);
    expect(w1.y).toBeLessThanOrEqual(260 - w1.r - 56);
    expect(coord.x).toBeGreaterThanOrEqual(coord.r + 24);
    expect(coord.y).toBeGreaterThanOrEqual(coord.r + 44);

    // Degenerate tiny container falls back to center instead of inverted range
    const tiny = clampNodePosition(10, 10, 20, 40, 60);
    expect(tiny).toEqual({ x: 20, y: 30 });
  });
});

describe("computeClippedEdge", () => {
  it("clips endpoints outside both node bezels and bows spoke-to-spoke chords outward", () => {
    const pA = { x: 200, y: 120, r: 20 };
    const pB = { x: 440, y: 120, r: 20 };
    const cx = 320;
    const cy = 240;

    const spoke = computeClippedEdge(pA, pB, cx, cy, false);
    // Straight midpoint is (320, 120), above center (320, 240), so outward bow goes up (y < 120)
    expect(spoke.midY).toBeLessThan(120);

    // Verify path start/end lie at distance r + 5.5 from each node center
    const m = spoke.dAB.match(
      /^M ([\d.-]+) ([\d.-]+) Q ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)$/,
    );
    expect(m).not.toBeNull();
    const sx = Number(m![1]);
    const sy = Number(m![2]);
    const ex = Number(m![5]);
    const ey = Number(m![6]);
    expect(Math.hypot(sx - pA.x, sy - pA.y)).toBeCloseTo(pA.r + 5.5, 0);
    expect(Math.hypot(ex - pB.x, ey - pB.y)).toBeCloseTo(pB.r + 5.5, 0);

    // Hub edge stays gently bowed relative to spoke-to-spoke outward arc
    const hub = computeClippedEdge(pA, pB, cx, cy, true);
    expect(Math.abs(hub.midY - 120)).toBeLessThan(Math.abs(spoke.midY - 120));
    expect(Math.abs(hub.midY - 120)).toBeLessThanOrEqual(18);
  });
});

describe("placeSpeechBubbles", () => {
  const members = [
    makeMember({ memberId: "m-coord", handle: "coordinator", role: "coordinator" }),
    makeMember({ memberId: "m-ver", handle: "verifier", role: "verifier" }),
    makeMember({ memberId: "m-w1", handle: "worker-1" }),
    makeMember({ memberId: "m-w2", handle: "worker-2" }),
  ];
  const posts: SwarmPost[] = [
    makePost({
      seq: 1,
      fromMemberId: null,
      fromHandle: "user",
      resolvedMemberIds: ["m-coord"],
      body: "Start the refactor",
    }),
    makePost({
      seq: 2,
      fromMemberId: "m-coord",
      fromHandle: "coordinator",
      resolvedMemberIds: ["m-w1", "m-w2"],
      body: "Split parsing and verification",
    }),
    makePost({
      seq: 3,
      fromMemberId: "m-w1",
      fromHandle: "worker-1",
      resolvedMemberIds: ["m-coord"],
      body: "Updated tokenizer and ran unit tests",
    }),
    makePost({
      seq: 4,
      fromMemberId: "m-ver",
      fromHandle: "verifier",
      resolvedMemberIds: ["m-coord"],
      body: "All checks green on latest commit",
    }),
  ];

  function setup(width: number, height: number, pinned?: Map<string, NormalizedPin>) {
    const nodes = constellationNodes(members, posts, []);
    const positions = layoutConstellationNodes(nodes, width, height, pinned);
    const valid = new Set(nodes.map((n) => n.key));
    const edges = constellationEdges(posts, valid);
    const edgeGeoms = new Map<string, EdgeGeometry>();
    for (const e of edges) {
      const pA = positions.get(e.a)!;
      const pB = positions.get(e.b)!;
      edgeGeoms.set(
        e.key,
        computeClippedEdge(
          pA,
          pB,
          width * 0.5,
          height * 0.5,
          e.a === "m-coord" || e.b === "m-coord" || e.isSteer,
        ),
      );
    }
    return { positions, edgeGeoms };
  }

  it("respects latest, recent (wide vs compact), and hover bubble modes", () => {
    const { positions, edgeGeoms } = setup(680, 460);

    const latest = placeSpeechBubbles({
      posts,
      positions,
      edgeGeoms,
      width: 680,
      height: 460,
      cx: 340,
      cy: 230,
      mode: "latest",
      hoveredNodeKey: null,
      dragging: false,
    });
    expect(latest).toHaveLength(1);
    expect(latest[0]!.speakerKey).toBe("m-ver");
    expect(latest[0]!.fresh).toBe(true);

    const latestHover = placeSpeechBubbles({
      posts,
      positions,
      edgeGeoms,
      width: 680,
      height: 460,
      cx: 340,
      cy: 230,
      mode: "latest",
      hoveredNodeKey: "m-w1",
      dragging: false,
    });
    expect(latestHover).toHaveLength(1);
    expect(latestHover[0]!.speakerKey).toBe("m-w1");

    const recentWide = placeSpeechBubbles({
      posts,
      positions,
      edgeGeoms,
      width: 680,
      height: 460,
      cx: 340,
      cy: 230,
      mode: "recent",
      hoveredNodeKey: null,
      dragging: false,
    });
    expect(recentWide).toHaveLength(3);

    const compact = setup(460, 320);
    const recentCompact = placeSpeechBubbles({
      posts,
      positions: compact.positions,
      edgeGeoms: compact.edgeGeoms,
      width: 460,
      height: 320,
      cx: 230,
      cy: 160,
      mode: "recent",
      hoveredNodeKey: null,
      dragging: false,
    });
    expect(recentCompact).toHaveLength(2);

    const hoverIdle = placeSpeechBubbles({
      posts,
      positions,
      edgeGeoms,
      width: 680,
      height: 460,
      cx: 340,
      cy: 230,
      mode: "hover",
      hoveredNodeKey: null,
      dragging: false,
    });
    expect(hoverIdle).toHaveLength(0);

    const hoverActive = placeSpeechBubbles({
      posts,
      positions,
      edgeGeoms,
      width: 680,
      height: 460,
      cx: 340,
      cy: 230,
      mode: "hover",
      hoveredNodeKey: "m-coord",
      dragging: false,
    });
    expect(hoverActive).toHaveLength(1);
    expect(hoverActive[0]!.speakerKey).toBe("m-coord");

    const hoverDragging = placeSpeechBubbles({
      posts,
      positions,
      edgeGeoms,
      width: 680,
      height: 460,
      cx: 340,
      cy: 230,
      mode: "hover",
      hoveredNodeKey: "m-coord",
      dragging: true,
    });
    expect(hoverDragging).toHaveLength(0);
  });

  it("never clips bubbles outside viewport/HUD/legend bounds even for edge-pinned nodes", () => {
    const pinned = new Map<string, NormalizedPin>([
      ["m-ver", { nx: 0.98, ny: 0.95 }],
      ["m-w1", { nx: 0.02, ny: 0.1 }],
      ["m-coord", { nx: 0.95, ny: 0.12 }],
    ]);
    const width = 620;
    const height = 420;
    const { positions, edgeGeoms } = setup(width, height, pinned);

    const placed = placeSpeechBubbles({
      posts,
      positions,
      edgeGeoms,
      width,
      height,
      cx: width * 0.5,
      cy: height * 0.5,
      mode: "recent",
      hoveredNodeKey: null,
      dragging: false,
    });

    expect(placed).toHaveLength(3);
    for (const b of placed) {
      expect(b.x).toBeGreaterThanOrEqual(12);
      expect(b.x + b.w).toBeLessThanOrEqual(width - 12);
      expect(b.y).toBeGreaterThanOrEqual(40);
      expect(b.y + b.h).toBeLessThanOrEqual(height - 38);
    }

    // Check pairwise non-overlap of placed bubbles
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i]!;
        const b = placed[j]!;
        const xOv = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
        const yOv = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        expect(xOv * yOv).toBe(0);
      }
    }
  });
});
