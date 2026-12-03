import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  SwarmActivityEntry,
  SwarmMeta,
  SwarmPost,
} from "@omp-ui/core/types";
import { swarmStateLabel } from "@omp-ui/core/swarm";
import {
  clampNodePosition,
  computeClippedEdge,
  constellationEdges,
  constellationNodes,
  constellationPairKey,
  constellationPostPreview,
  layoutConstellationNodes,
  placeSpeechBubbles,
  YOU_NODE_KEY,
  type ConstellationBubbleMode,
  type ConstellationNode,
  type EdgeGeometry,
  type NormalizedPin,
} from "../../lib/swarm-constellation";
import {
  elapsedLabel,
  isSwarmMilestone,
  latestActivityByMember,
} from "../../lib/swarm-stage";
import { useStore } from "../../store";
import { Button, Empty, IconButton, IconClose } from "../ui";
import { SwarmPostCard } from "./SwarmPostCard";

const SVG_NS = "http://www.w3.org/2000/svg";
const DEFAULT_CANVAS_SIZE = { width: 640, height: 440 };
const DRAG_THRESHOLD_PX = 4;
const PULSE_DURATION_MS = 880;
const RIPPLE_DURATION_MS = 420;

interface PulseParticle {
  id: number;
  edgeKey: string;
  forward: boolean;
  toKey: string;
  color: string;
  startMs: number;
  durationMs: number;
}

interface ArrivalRipple {
  id: number;
  nodeKey: string;
  color: string;
  startMs: number;
  durationMs: number;
}

interface DragState {
  key: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
  curX: number;
  curY: number;
  r: number;
  moved: boolean;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function postToneColor(kind: SwarmPost["kind"]): string {
  switch (kind) {
    case "user-steer":
    case "brief":
      return "var(--color-iris)";
    case "system":
      return "var(--color-copper)";
    case "message":
      return "var(--color-signal)";
  }
}

function tickerBorderClass(kind: SwarmPost["kind"]): string {
  switch (kind) {
    case "user-steer":
      return "border-l-iris";
    case "brief":
      return "border-l-iris/70";
    case "system":
      return "border-l-copper";
    case "message":
      return "border-l-signal/60";
  }
}

function formatTargets(post: SwarmPost): string {
  if (post.to.length === 0) return "@all";
  return post.to.map((t) => (t.startsWith("@") ? t : `@${t}`)).join(", ");
}

function escapeAttrSelector(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/["\\]/g, "\\$&");
}

function easeOutCubic(t: number): number {
  const inv = 1 - Math.max(0, Math.min(1, t));
  return 1 - inv * inv * inv;
}

function nodeBezelColor(node: ConstellationNode): string {
  if (node.phase === "needs-you") return "var(--color-copper)";
  if (node.phase === "paused") return "var(--color-rose)";
  if (node.phase === "working") {
    return node.role === "verifier" ? "var(--color-iris)" : "var(--color-signal)";
  }
  if (node.phase === "retired") return "var(--color-line-strong)";
  return node.role === "verifier" ? "var(--color-iris-dim)" : "var(--color-line-strong)";
}

export function SwarmStageConstellation({
  active,
  meta,
  posts,
  activity,
  pendingApprovalTabIds,
  error,
  onFillPosts,
  onOpenMember,
}: {
  tabId: string;
  active: boolean;
  meta: SwarmMeta;
  posts: readonly SwarmPost[];
  activity: readonly SwarmActivityEntry[];
  pendingApprovalTabIds: readonly string[];
  error: string | null;
  onFillPosts: () => void;
  onOpenMember: (memberId: string) => void;
}) {
  const headSeq = useStore((s) => s.swarmsById[meta.swarmId]?.headSeq ?? meta.postCount);

  const graphRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pulsesLayerRef = useRef<SVGGElement | null>(null);
  const tickerListRef = useRef<HTMLDivElement | null>(null);

  const [canvasSize, setCanvasSize] = useState(DEFAULT_CANVAS_SIZE);
  const [bubbleMode, setBubbleMode] = useState<ConstellationBubbleMode>("latest");
  const [tickerFilter, setTickerFilter] = useState<"all" | "milestones">("all");
  const [hoveredNodeKey, setHoveredNodeKey] = useState<string | null>(null);
  const [hoveredEdgeKey, setHoveredEdgeKey] = useState<string | null>(null);
  const [hoveredPostSeq, setHoveredPostSeq] = useState<number | null>(null);
  const [selectedPostSeq, setSelectedPostSeq] = useState<number | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);

  // Scoped per swarmId so switching swarms immediately resets pins and channel lock.
  const [pinState, setPinState] = useState<{
    swarmId: string;
    pins: Map<string, NormalizedPin>;
  }>(() => ({ swarmId: meta.swarmId, pins: new Map() }));
  const [lockState, setLockState] = useState<{
    swarmId: string;
    edgeKey: string | null;
  }>(() => ({ swarmId: meta.swarmId, edgeKey: null }));

  const pinnedPositions = useMemo(
    () => (pinState.swarmId === meta.swarmId ? pinState.pins : new Map<string, NormalizedPin>()),
    [pinState, meta.swarmId],
  );
  const lockedEdgeKey = lockState.swarmId === meta.swarmId ? lockState.edgeKey : null;

  const setLockedEdgeKey = useCallback(
    (next: string | null | ((prev: string | null) => string | null)) => {
      setLockState((cur) => {
        const prev = cur.swarmId === meta.swarmId ? cur.edgeKey : null;
        const resolved = typeof next === "function" ? next(prev) : next;
        return { swarmId: meta.swarmId, edgeKey: resolved };
      });
    },
    [meta.swarmId],
  );

  // Ticker scroll-away tracking for "N new" jump-to-top pill.
  const [unseenCount, setUnseenCount] = useState(0);
  const nearTopRef = useRef(true);
  const prevTickerHeadRef = useRef<{ swarmId: string; seq: number }>({
    swarmId: meta.swarmId,
    seq: posts.length > 0 ? posts[posts.length - 1]!.seq : 0,
  });

  // Backfill full board history on mount and whenever headSeq advances.
  useEffect(() => {
    onFillPosts();
  }, [meta.swarmId, headSeq, onFillPosts]);

  // Measure the graph container.
  useEffect(() => {
    const el = graphRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w > 0 && h > 0) {
        setCanvasSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const selectedPost = useMemo(
    () => (selectedPostSeq !== null ? (posts.find((p) => p.seq === selectedPostSeq) ?? null) : null),
    [posts, selectedPostSeq],
  );

  // Escape clears selected post or locked channel (never closes SwarmMemberDrawer, which handles Escape first).
  useEffect(() => {
    if (lockedEdgeKey === null && selectedPostSeq === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (selectedPostSeq !== null) {
          setSelectedPostSeq(null);
        } else if (lockedEdgeKey !== null) {
          setLockedEdgeKey(null);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lockedEdgeKey, setLockedEdgeKey, selectedPostSeq]);

  const nodes = useMemo(
    () => constellationNodes(meta.members, posts, pendingApprovalTabIds),
    [meta.members, posts, pendingApprovalTabIds],
  );

  const validNodeKeys = useMemo(() => new Set(nodes.map((n) => n.key)), [nodes]);
  const nodeByKey = useMemo(() => new Map(nodes.map((n) => [n.key, n])), [nodes]);
  const edges = useMemo(() => constellationEdges(posts, validNodeKeys), [posts, validNodeKeys]);
  const edgeByKey = useMemo(() => new Map(edges.map((e) => [e.key, e])), [edges]);
  const latestActivity = useMemo(() => latestActivityByMember(activity), [activity]);

  const postShareByKey = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of posts) {
      if (p.fromMemberId !== null) {
        counts.set(p.fromMemberId, (counts.get(p.fromMemberId) ?? 0) + 1);
      }
    }
    const denom = Math.max(1, posts.length);
    const shares = new Map<string, number>();
    for (const [k, c] of counts) {
      shares.set(k, Math.min(1, c / denom));
    }
    return shares;
  }, [posts]);

  const positions = useMemo(
    () => layoutConstellationNodes(nodes, canvasSize.width, canvasSize.height, pinnedPositions),
    [nodes, canvasSize.width, canvasSize.height, pinnedPositions],
  );

  const coordinatorKey = useMemo(
    () => nodes.find((n) => n.role === "coordinator")?.key ?? null,
    [nodes],
  );

  const edgeGeoms = useMemo(() => {
    const map = new Map<string, EdgeGeometry>();
    const cx = canvasSize.width * 0.5;
    const cy = canvasSize.height * 0.5;
    for (const edge of edges) {
      const pA = positions.get(edge.a);
      const pB = positions.get(edge.b);
      if (!pA || !pB) continue;
      const isHub = edge.a === coordinatorKey || edge.b === coordinatorKey || edge.isSteer;
      map.set(edge.key, computeClippedEdge(pA, pB, cx, cy, isHub));
    }
    return map;
  }, [edges, positions, canvasSize.width, canvasSize.height, coordinatorKey]);

  const bubbles = useMemo(
    () =>
      placeSpeechBubbles({
        posts,
        positions,
        edgeGeoms,
        width: canvasSize.width,
        height: canvasSize.height,
        cx: canvasSize.width * 0.5,
        cy: canvasSize.height * 0.5,
        mode: bubbleMode,
        hoveredNodeKey,
        dragging: draggingKey !== null,
      }),
    [
      posts,
      positions,
      edgeGeoms,
      canvasSize.width,
      canvasSize.height,
      bubbleMode,
      hoveredNodeKey,
      draggingKey,
    ],
  );

  // Clear stale locked edge if it no longer exists.
  const effectiveLockedEdge =
    lockedEdgeKey !== null ? (edgeByKey.get(lockedEdgeKey) ?? null) : null;

  // Focus set (nodes & edges highlighted without remounting SVG nodes).
  const focus = useMemo(() => {
    const activeNodes = new Set<string>();
    const activeEdges = new Set<string>();

    if (hoveredPostSeq !== null) {
      const post = posts.find((p) => p.seq === hoveredPostSeq);
      if (post) {
        const fromKey = post.fromMemberId ?? YOU_NODE_KEY;
        if (validNodeKeys.has(fromKey)) activeNodes.add(fromKey);
        for (const toId of post.resolvedMemberIds) {
          if (toId === fromKey || !validNodeKeys.has(toId)) continue;
          activeNodes.add(toId);
          activeEdges.add(constellationPairKey(fromKey, toId));
        }
        return { hasFocus: true, activeNodes, activeEdges };
      }
    }

    if (hoveredEdgeKey !== null) {
      const edge = edgeByKey.get(hoveredEdgeKey);
      if (edge) {
        activeEdges.add(edge.key);
        activeNodes.add(edge.a);
        activeNodes.add(edge.b);
        return { hasFocus: true, activeNodes, activeEdges };
      }
    }

    if (hoveredNodeKey !== null && validNodeKeys.has(hoveredNodeKey)) {
      activeNodes.add(hoveredNodeKey);
      for (const edge of edges) {
        if (edge.a === hoveredNodeKey || edge.b === hoveredNodeKey) {
          activeEdges.add(edge.key);
          activeNodes.add(edge.a);
          activeNodes.add(edge.b);
        }
      }
      return { hasFocus: true, activeNodes, activeEdges };
    }

    if (effectiveLockedEdge !== null) {
      activeEdges.add(effectiveLockedEdge.key);
      activeNodes.add(effectiveLockedEdge.a);
      activeNodes.add(effectiveLockedEdge.b);
      return { hasFocus: true, activeNodes, activeEdges };
    }

    return { hasFocus: false, activeNodes, activeEdges };
  }, [
    hoveredPostSeq,
    hoveredEdgeKey,
    hoveredNodeKey,
    effectiveLockedEdge,
    posts,
    validNodeKeys,
    edgeByKey,
    edges,
  ]);

  // Keep refs of latest layout/edges for rAF pulse and drag callbacks.
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;
  const canvasSizeRef = useRef(canvasSize);
  canvasSizeRef.current = canvasSize;
  const coordinatorKeyRef = useRef(coordinatorKey);
  coordinatorKeyRef.current = coordinatorKey;

  // Pulse animation engine (zero idle CPU when queue is empty).
  const pulsesRef = useRef<PulseParticle[]>([]);
  const ripplesRef = useRef<ArrivalRipple[]>([]);
  const pulseNextIdRef = useRef(1);
  const pulseRafRef = useRef<number | null>(null);
  const lastSeenSeqRef = useRef<{ swarmId: string; maxSeq: number }>({
    swarmId: meta.swarmId,
    maxSeq: posts.reduce((m, p) => (p.seq > m ? p.seq : m), 0),
  });

  const stopPulseLoop = useCallback(() => {
    if (pulseRafRef.current !== null) {
      cancelAnimationFrame(pulseRafRef.current);
      pulseRafRef.current = null;
    }
    pulsesRef.current = [];
    ripplesRef.current = [];
    const layer = pulsesLayerRef.current;
    if (layer) layer.replaceChildren();
  }, []);

  const stepPulses = useCallback((now: number) => {
    const layer = pulsesLayerRef.current;
    const svg = svgRef.current;
    if (!layer || !svg || prefersReducedMotion()) {
      pulsesRef.current = [];
      ripplesRef.current = [];
      if (layer) layer.replaceChildren();
      pulseRafRef.current = null;
      return;
    }

    const nextPulses: PulseParticle[] = [];
    const nextRipples: ArrivalRipple[] = [];
    const frag = document.createDocumentFragment();

    for (const p of pulsesRef.current) {
      const elapsed = now - p.startMs;
      if (elapsed < 0) {
        nextPulses.push(p);
        continue;
      }
      const rawT = elapsed / p.durationMs;
      if (rawT >= 1) {
        nextRipples.push({
          id: pulseNextIdRef.current++,
          nodeKey: p.toKey,
          color: p.color,
          startMs: now,
          durationMs: RIPPLE_DURATION_MS,
        });
        continue;
      }

      const pathEl = svg.querySelector<SVGPathElement>(
        `path[data-constellation-edge-path="${escapeAttrSelector(p.edgeKey)}"]`,
      );
      if (pathEl && typeof pathEl.getTotalLength === "function") {
        const total = pathEl.getTotalLength();
        if (total > 0) {
          const eased = easeOutCubic(rawT);
          const trailOffsets = [0.09, 0.045, 0];
          const trailRadii = [2.2, 3.1, 4.4];
          const trailOpacities = [0.22, 0.45, 0.96];
          for (let i = 0; i < trailOffsets.length; i++) {
            const sampleT = Math.max(0, Math.min(1, eased - trailOffsets[i]!));
            const dist = p.forward ? total * sampleT : total * (1 - sampleT);
            const pt = pathEl.getPointAtLength(dist);
            const dot = document.createElementNS(SVG_NS, "circle");
            dot.setAttribute("cx", pt.x.toFixed(1));
            dot.setAttribute("cy", pt.y.toFixed(1));
            dot.setAttribute("r", String(trailRadii[i]!));
            dot.setAttribute("fill", p.color);
            dot.setAttribute("fill-opacity", String(trailOpacities[i]!));
            frag.appendChild(dot);
          }
        }
      }
      nextPulses.push(p);
    }

    const currentRipples = [...ripplesRef.current, ...nextRipples];
    const survivingRipples: ArrivalRipple[] = [];
    for (const rip of currentRipples) {
      const elapsed = now - rip.startMs;
      const rawT = elapsed / rip.durationMs;
      if (rawT >= 1) continue;
      const pos = positionsRef.current.get(rip.nodeKey);
      if (pos) {
        const eased = easeOutCubic(rawT);
        const circle = document.createElementNS(SVG_NS, "circle");
        circle.setAttribute("cx", pos.x.toFixed(1));
        circle.setAttribute("cy", pos.y.toFixed(1));
        circle.setAttribute("r", (pos.r + 2 + eased * 14).toFixed(1));
        circle.setAttribute("fill", "none");
        circle.setAttribute("stroke", rip.color);
        circle.setAttribute("stroke-width", "1.6");
        circle.setAttribute("stroke-opacity", (0.65 * (1 - eased)).toFixed(2));
        frag.appendChild(circle);
      }
      survivingRipples.push(rip);
    }

    layer.replaceChildren(frag);
    pulsesRef.current = nextPulses;
    ripplesRef.current = survivingRipples;

    if (nextPulses.length > 0 || survivingRipples.length > 0) {
      pulseRafRef.current = requestAnimationFrame(stepPulses);
    } else {
      pulseRafRef.current = null;
    }
  }, []);

  const triggerPostPulses = useCallback(
    (post: SwarmPost) => {
      if (prefersReducedMotion()) return;
      const fromKey = post.fromMemberId ?? YOU_NODE_KEY;
      if (!validNodeKeys.has(fromKey)) return;
      const color = postToneColor(post.kind);
      const now = performance.now();
      const seen = new Set<string>();
      let added = false;

      for (const toId of post.resolvedMemberIds) {
        if (toId === fromKey || !validNodeKeys.has(toId) || seen.has(toId)) continue;
        seen.add(toId);
        const key = constellationPairKey(fromKey, toId);
        const a = fromKey < toId ? fromKey : toId;
        pulsesRef.current.push({
          id: pulseNextIdRef.current++,
          edgeKey: key,
          forward: fromKey === a,
          toKey: toId,
          color,
          startMs: now,
          durationMs: PULSE_DURATION_MS,
        });
        added = true;
      }

      if (added && pulseRafRef.current === null) {
        pulseRafRef.current = requestAnimationFrame(stepPulses);
      }
    },
    [validNodeKeys, stepPulses],
  );

  // Auto-spawn pulses only for newly arriving posts while the tab is active.
  useEffect(() => {
    if (lastSeenSeqRef.current.swarmId !== meta.swarmId) {
      const maxSeq = posts.reduce((m, p) => (p.seq > m ? p.seq : m), 0);
      lastSeenSeqRef.current = { swarmId: meta.swarmId, maxSeq };
      stopPulseLoop();
      return;
    }
    const prevMax = lastSeenSeqRef.current.maxSeq;
    const arrived = posts.filter((p) => p.seq > prevMax);
    if (arrived.length === 0) return;

    const nextMax = arrived.reduce((m, p) => (p.seq > m ? p.seq : m), prevMax);
    lastSeenSeqRef.current.maxSeq = nextMax;

    if (!active) return;
    // Cap burst if a backfill page just loaded dozens of posts at once.
    const toAnimate = arrived.slice(-6);
    for (const p of toAnimate) {
      triggerPostPulses(p);
    }
  }, [meta.swarmId, posts, active, triggerPostPulses, stopPulseLoop]);

  useEffect(() => {
    if (!active) stopPulseLoop();
    return () => stopPulseLoop();
  }, [active, stopPulseLoop]);

  // Pointer-capture drag with direct DOM updates via rAF.
  const dragRef = useRef<DragState | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const pendingOpenTimerRef = useRef<number | null>(null);

  const flushDragFrame = useCallback(() => {
    dragRafRef.current = null;
    const drag = dragRef.current;
    const svg = svgRef.current;
    if (!drag || !drag.moved || !svg) return;

    const nodeGroup = svg.querySelector<SVGGElement>(
      `g[data-constellation-node="${escapeAttrSelector(drag.key)}"]`,
    );
    if (nodeGroup) {
      nodeGroup.setAttribute("transform", `translate(${drag.curX.toFixed(1)}, ${drag.curY.toFixed(1)})`);
    }

    const { width, height } = canvasSizeRef.current;
    const cx = width * 0.5;
    const cy = height * 0.5;
    const coordKey = coordinatorKeyRef.current;

    for (const edge of edgesRef.current) {
      if (edge.a !== drag.key && edge.b !== drag.key) continue;
      const pA =
        edge.a === drag.key
          ? { x: drag.curX, y: drag.curY, r: drag.r }
          : positionsRef.current.get(edge.a);
      const pB =
        edge.b === drag.key
          ? { x: drag.curX, y: drag.curY, r: drag.r }
          : positionsRef.current.get(edge.b);
      if (!pA || !pB) continue;

      const isHub = edge.a === coordKey || edge.b === coordKey || edge.isSteer;
      const geom = computeClippedEdge(pA, pB, cx, cy, isHub);
      const edgeGroup = svg.querySelector<SVGGElement>(
        `g[data-constellation-edge="${escapeAttrSelector(edge.key)}"]`,
      );
      if (!edgeGroup) continue;

      const visPath = edgeGroup.querySelector<SVGPathElement>("path[data-constellation-edge-path]");
      if (visPath) visPath.setAttribute("d", geom.dAB);
      const hitPath = edgeGroup.querySelector<SVGPathElement>("path[data-constellation-edge-hit]");
      if (hitPath) hitPath.setAttribute("d", geom.dAB);
      const midGroup = edgeGroup.querySelector<SVGGElement>("g[data-constellation-edge-mid]");
      if (midGroup) {
        midGroup.setAttribute(
          "transform",
          `translate(${geom.midX.toFixed(1)}, ${geom.midY.toFixed(1)})`,
        );
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
      }
      if (pendingOpenTimerRef.current !== null) {
        window.clearTimeout(pendingOpenTimerRef.current);
      }
    };
  }, []);

  const handleNodePointerDown = useCallback(
    (node: ConstellationNode, e: ReactPointerEvent<SVGGElement>) => {
      if (e.button !== 0) return;
      const pos = positions.get(node.key);
      if (!pos) return;
      e.stopPropagation();
      if (pendingOpenTimerRef.current !== null) {
        window.clearTimeout(pendingOpenTimerRef.current);
        pendingOpenTimerRef.current = null;
      }
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // jsdom or synthetic pointer events may lack active pointer capture.
      }
      dragRef.current = {
        key: node.key,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: pos.x,
        origY: pos.y,
        curX: pos.x,
        curY: pos.y,
        r: pos.r,
        moved: false,
      };
    },
    [positions],
  );

  const handleNodePointerMove = useCallback(
    (node: ConstellationNode, e: ReactPointerEvent<SVGGElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.key !== node.key || drag.pointerId !== e.pointerId) return;
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        drag.moved = true;
        setDraggingKey(node.key);
      }
      const { width, height } = canvasSizeRef.current;
      const clamped = clampNodePosition(drag.origX + dx, drag.origY + dy, drag.r, width, height);
      drag.curX = clamped.x;
      drag.curY = clamped.y;
      if (dragRafRef.current === null) {
        dragRafRef.current = requestAnimationFrame(flushDragFrame);
      }
    },
    [flushDragFrame],
  );

  const finishNodePointer = useCallback(
    (node: ConstellationNode, e: ReactPointerEvent<SVGGElement>, cancelled: boolean) => {
      const drag = dragRef.current;
      if (!drag || drag.key !== node.key || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;
      if (dragRafRef.current !== null) {
        cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore in environments without pointer capture.
      }

      if (drag.moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        const { width, height } = canvasSizeRef.current;
        const nx = drag.curX / Math.max(1, width);
        const ny = drag.curY / Math.max(1, height);
        setPinState((cur) => {
          const next = new Map(cur.swarmId === meta.swarmId ? cur.pins : undefined);
          next.set(node.key, { nx, ny });
          return { swarmId: meta.swarmId, pins: next };
        });
        setDraggingKey(null);
      } else if (cancelled) {
        suppressClickRef.current = false;
      }
    },
    [meta.swarmId],
  );

  const handleNodeDoubleClick = useCallback(
    (node: ConstellationNode, e: React.MouseEvent<SVGGElement>) => {
      e.stopPropagation();
      if (pendingOpenTimerRef.current !== null) {
        window.clearTimeout(pendingOpenTimerRef.current);
        pendingOpenTimerRef.current = null;
      }
      if (!pinnedPositions.has(node.key)) return;
      setPinState((cur) => {
        const next = new Map(cur.swarmId === meta.swarmId ? cur.pins : undefined);
        next.delete(node.key);
        return { swarmId: meta.swarmId, pins: next };
      });
    },
    [meta.swarmId, pinnedPositions],
  );

  const handleNodeKeyDown = useCallback(
    (node: ConstellationNode, e: ReactKeyboardEvent<SVGGElement>) => {
      if (node.member === null) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onOpenMember(node.member.memberId);
      }
    },
    [onOpenMember],
  );

  // Ticker filtering: channel lock + All/Milestones.
  const tickerPosts = useMemo(() => {
    const filtered = posts.filter((post) => {
      if (tickerFilter === "milestones" && !isSwarmMilestone(post, meta.members)) {
        return false;
      }
      if (effectiveLockedEdge !== null) {
        const fromKey = post.fromMemberId ?? YOU_NODE_KEY;
        const hitsPair = post.resolvedMemberIds.some(
          (toId) =>
            toId !== fromKey &&
            constellationPairKey(fromKey, toId) === effectiveLockedEdge.key,
        );
        if (!hitsPair) return false;
      }
      return true;
    });
    return filtered.reverse();
  }, [posts, tickerFilter, meta.members, effectiveLockedEdge]);

  // Track new posts while scrolled away from top of the ticker.
  useEffect(() => {
    const newestSeq = tickerPosts.length > 0 ? tickerPosts[0]!.seq : 0;
    if (prevTickerHeadRef.current.swarmId !== meta.swarmId) {
      prevTickerHeadRef.current = { swarmId: meta.swarmId, seq: newestSeq };
      setUnseenCount(0);
      return;
    }
    if (newestSeq > prevTickerHeadRef.current.seq) {
      const added = tickerPosts.filter((p) => p.seq > prevTickerHeadRef.current.seq).length;
      prevTickerHeadRef.current.seq = newestSeq;
      if (!nearTopRef.current && added > 0) {
        setUnseenCount((c) => c + added);
      }
    } else if (newestSeq < prevTickerHeadRef.current.seq) {
      prevTickerHeadRef.current.seq = newestSeq;
    }
  }, [meta.swarmId, tickerPosts]);

  const handleTickerScroll = useCallback(() => {
    const el = tickerListRef.current;
    if (!el) return;
    const isNearTop = el.scrollTop <= 16;
    nearTopRef.current = isNearTop;
    if (isNearTop && unseenCount > 0) {
      setUnseenCount(0);
    }
  }, [unseenCount]);

  const jumpTickerToTop = useCallback(() => {
    tickerListRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    nearTopRef.current = true;
    setUnseenCount(0);
  }, []);

  const nodeDisplayLabel = (key: string): string => {
    const n = nodeByKey.get(key);
    if (!n) return key;
    return n.isYou ? "You" : `@${n.handle}`;
  };

  return (
    <div
      data-swarm-constellation
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface"
    >
      {error !== null && (
        <div className="shrink-0 px-3 pt-2">
          <div className="flex items-center justify-between gap-2 rounded border border-rose-dim/50 bg-rose-wash px-2.5 py-1.5 text-xs text-rose">
            <span className="min-w-0 truncate">{error}</span>
            <Button size="xs" tone="rose" onClick={onFillPosts}>
              Retry
            </Button>
          </div>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_280px] grid-rows-[minmax(0,1fr)] overflow-hidden @max-[780px]:grid-cols-1 @max-[780px]:grid-rows-[minmax(0,1fr)_min(210px,42%)]">
        {/* Constellation Graph Pane */}
        <div
          ref={graphRef}
          className="relative min-h-0 min-w-0 overflow-hidden select-none border-r border-line bg-surface @max-[780px]:border-r-0 @max-[780px]:border-b"
        >
          {/* Top-left HUD: Channel lock + Reset layout */}
          <div className="pointer-events-none absolute top-2 left-2.5 z-10 flex flex-wrap items-center gap-1.5">
            {effectiveLockedEdge !== null && (
              <div
                data-constellation-channel-pill
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded border border-signal/40 bg-raised/95 px-2 py-0.5 text-[11px] font-medium text-ink shadow-xs"
              >
                <span className="font-mono text-signal">
                  {`Channel: ${nodeDisplayLabel(effectiveLockedEdge.a)} ↔ ${nodeDisplayLabel(effectiveLockedEdge.b)}`}
                </span>
                <button
                  type="button"
                  aria-label="Clear channel filter"
                  onClick={() => setLockedEdgeKey(null)}
                  className="rounded px-1 text-ink-dim hover:bg-hover hover:text-ink"
                >
                  ×
                </button>
              </div>
            )}
            {pinnedPositions.size > 0 && (
              <button
                type="button"
                onClick={() => setPinState({ swarmId: meta.swarmId, pins: new Map() })}
                className="pointer-events-auto rounded border border-line bg-raised/95 px-2 py-0.5 text-[11px] font-medium text-ink-dim shadow-xs hover:bg-hover hover:text-ink"
              >
                Reset layout
              </button>
            )}
          </div>

          {/* Top-right HUD: Bubble density selector */}
          <div className="absolute top-2 right-2.5 z-10 flex items-center gap-1.5 rounded border border-line bg-raised/95 px-1.5 py-0.5 shadow-xs">
            <span className="text-[10px] font-medium text-ink-faint">Bubbles</span>
            <div role="group" aria-label="Speech bubbles" className="inline-flex items-center gap-0.5">
              {(["latest", "recent", "hover"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={bubbleMode === m}
                  onClick={() => setBubbleMode(m)}
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium capitalize transition-colors ${
                    bubbleMode === m
                      ? "bg-hover text-ink"
                      : "text-ink-dim hover:text-ink"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          {/* Main SVG Topology */}
          <svg
            ref={svgRef}
            width={canvasSize.width}
            height={canvasSize.height}
            viewBox={`0 0 ${canvasSize.width} ${canvasSize.height}`}
            role="group"
            aria-label="Swarm communication constellation"
            onClick={() => {
              if (lockedEdgeKey !== null) setLockedEdgeKey(null);
            }}
            className="block h-full w-full"
          >
            {/* Layer 1: Communication edges */}
            <g data-constellation-layer="edges">
              {edges.map((edge) => {
                const geom = edgeGeoms.get(edge.key);
                if (!geom) return null;
                const isLocked = effectiveLockedEdge?.key === edge.key;
                const isHighlighted = !focus.hasFocus || focus.activeEdges.has(edge.key);
                const strokeWidth = Math.min(3.4, 1.15 + Math.log2(edge.count) * 0.72);
                const strokeColor = isLocked
                  ? edge.isSteer
                    ? "var(--color-iris)"
                    : "var(--color-signal)"
                  : edge.isSteer
                    ? "var(--color-iris-dim)"
                    : hoveredEdgeKey === edge.key || (focus.hasFocus && isHighlighted)
                      ? "var(--color-ink-mid)"
                      : "var(--color-line-strong)";

                const showMidBadge =
                  edge.count > 1 || isLocked || hoveredEdgeKey === edge.key;
                const arrowAngleDeg =
                  ((edge.lastFrom === edge.a ? geom.tangAngle : geom.tangAngle + Math.PI) * 180) /
                  Math.PI;

                return (
                  <g
                    key={edge.key}
                    data-constellation-edge={edge.key}
                    className={
                      focus.hasFocus
                        ? isHighlighted
                          ? "constellation-focus cursor-pointer"
                          : "constellation-dim cursor-pointer"
                        : "constellation-focus cursor-pointer"
                    }
                    onMouseEnter={() => setHoveredEdgeKey(edge.key)}
                    onMouseLeave={() =>
                      setHoveredEdgeKey((cur) => (cur === edge.key ? null : cur))
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      setLockedEdgeKey((prev) => (prev === edge.key ? null : edge.key));
                    }}
                  >
                    <path
                      data-constellation-edge-hit=""
                      d={geom.dAB}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={16}
                    />
                    <path
                      data-constellation-edge-path={edge.key}
                      d={geom.dAB}
                      fill="none"
                      stroke={strokeColor}
                      strokeWidth={isLocked ? strokeWidth + 0.7 : strokeWidth}
                      strokeDasharray={edge.isSteer ? "4 3" : undefined}
                      strokeLinecap="round"
                    />
                    <g
                      data-constellation-edge-mid=""
                      transform={`translate(${geom.midX.toFixed(1)}, ${geom.midY.toFixed(1)})`}
                    >
                      <polygon
                        points="-4,-3 4,0 -4,3"
                        transform={`rotate(${arrowAngleDeg.toFixed(1)})`}
                        fill={strokeColor}
                        opacity={isHighlighted ? 0.9 : 0.45}
                      />
                      {showMidBadge && (
                        <g transform="translate(0, -11)">
                          <rect
                            x={-11}
                            y={-7}
                            width={22}
                            height={14}
                            rx={7}
                            fill="var(--color-raised)"
                            stroke={isLocked ? strokeColor : "var(--color-line)"}
                            strokeWidth={1}
                          />
                          <text
                            x={0}
                            y={3.5}
                            textAnchor="middle"
                            fontSize={9}
                            className="font-mono"
                            fill={isLocked ? strokeColor : "var(--color-ink-dim)"}
                          >
                            {edge.count}
                          </text>
                        </g>
                      )}
                    </g>
                  </g>
                );
              })}
            </g>

            {/* Layer 2: Speech bubble leader tethers (behind nodes) */}
            <g data-constellation-layer="tethers" className="pointer-events-none">
              {bubbles.map((b) => (
                <g key={`tether-${b.speakerKey}-${b.post.seq}`}>
                  <line
                    x1={b.anchorX.toFixed(1)}
                    y1={b.anchorY.toFixed(1)}
                    x2={b.targetX.toFixed(1)}
                    y2={b.targetY.toFixed(1)}
                    stroke={b.fresh ? "var(--color-signal-dim)" : "var(--color-line-strong)"}
                    strokeWidth={1.1}
                    strokeDasharray="3 2.5"
                  />
                  <circle
                    cx={b.anchorX.toFixed(1)}
                    cy={b.anchorY.toFixed(1)}
                    r={2.5}
                    fill={b.fresh ? "var(--color-signal)" : "var(--color-ink-dim)"}
                  />
                </g>
              ))}
            </g>

            {/* Layer 3: Animated message pulses & arrival ripples (managed via rAF) */}
            <g
              ref={pulsesLayerRef}
              data-constellation-layer="pulses"
              className="pointer-events-none"
            />

            {/* Layer 4: Precision-instrument member medallions & You station */}
            <g data-constellation-layer="nodes">
              {nodes.map((node) => {
                const pos = positions.get(node.key);
                if (!pos) return null;
                const isHighlighted = !focus.hasFocus || focus.activeNodes.has(node.key);
                const isPinned = pinnedPositions.has(node.key);
                const isDragging = draggingKey === node.key;

                if (node.isYou) {
                  return (
                    <g
                      key={node.key}
                      data-constellation-node={node.key}
                      transform={`translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`}
                      className={`${
                        focus.hasFocus
                          ? isHighlighted
                            ? "constellation-focus"
                            : "constellation-dim"
                          : "constellation-focus"
                      } ${isDragging ? "cursor-grabbing" : "cursor-grab"}`}
                      onMouseEnter={() => setHoveredNodeKey(node.key)}
                      onMouseLeave={() =>
                        setHoveredNodeKey((cur) => (cur === node.key ? null : cur))
                      }
                      onPointerDown={(e) => handleNodePointerDown(node, e)}
                      onPointerMove={(e) => handleNodePointerMove(node, e)}
                      onPointerUp={(e) => finishNodePointer(node, e, false)}
                      onPointerCancel={(e) => finishNodePointer(node, e, true)}
                      onDoubleClick={(e) => handleNodeDoubleClick(node, e)}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <rect
                        x={-22}
                        y={-13}
                        width={44}
                        height={26}
                        rx={7}
                        fill="var(--color-iris-wash)"
                        stroke="var(--color-iris)"
                        strokeWidth={1.4}
                      />
                      <text
                        x={0}
                        y={4}
                        textAnchor="middle"
                        fontSize={10}
                        fontWeight={600}
                        className="font-mono"
                        fill="var(--color-iris)"
                      >
                        YOU
                      </text>
                      {isPinned && (
                        <circle cx={19} cy={10} r={2.2} fill="var(--color-iris)" />
                      )}
                    </g>
                  );
                }

                const member = node.member!;
                const r = pos.r;
                const innerR = r - 5;
                const bezelColor = nodeBezelColor(node);
                const isBooting = member.state === "booting" && node.phase === "working";
                const isActiveWorking = member.state === "active" && node.phase === "working";
                const isNeedsYou = node.phase === "needs-you";
                const isRetired = node.phase === "retired";
                const isPaused = node.phase === "paused";
                const outerCircumference = 2 * Math.PI * (r + 4);
                const innerCircumference = 2 * Math.PI * innerR;
                const share = postShareByKey.get(node.key) ?? 0;
                const act = latestActivity.get(member.memberId);
                const rawSubLabel =
                  act?.label || swarmStateLabel(member.state, member.pauseReason);
                const subLabel =
                  rawSubLabel.length <= 26
                    ? rawSubLabel
                    : `${rawSubLabel.slice(0, 25).trimEnd()}…`;

                return (
                  <g
                    key={node.key}
                    data-constellation-node={node.key}
                    data-constellation-handle={node.handle}
                    role="button"
                    tabIndex={0}
                    aria-label={`Inspect @${node.handle}`}
                    transform={`translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`}
                    className={`${
                      focus.hasFocus
                        ? isHighlighted
                          ? "constellation-focus"
                          : "constellation-dim"
                        : "constellation-focus"
                    } ${isDragging ? "cursor-grabbing" : "cursor-pointer"} focus:outline-none`}
                    onMouseEnter={() => setHoveredNodeKey(node.key)}
                    onMouseLeave={() =>
                      setHoveredNodeKey((cur) => (cur === node.key ? null : cur))
                    }
                    onPointerDown={(e) => handleNodePointerDown(node, e)}
                    onPointerMove={(e) => handleNodePointerMove(node, e)}
                    onPointerUp={(e) => finishNodePointer(node, e, false)}
                    onPointerCancel={(e) => finishNodePointer(node, e, true)}
                    onDoubleClick={(e) => handleNodeDoubleClick(node, e)}
                    onKeyDown={(e) => handleNodeKeyDown(node, e)}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current) {
                        suppressClickRef.current = false;
                        return;
                      }
                      if (e.detail >= 2) {
                        if (pendingOpenTimerRef.current !== null) {
                          window.clearTimeout(pendingOpenTimerRef.current);
                          pendingOpenTimerRef.current = null;
                        }
                        return;
                      }
                      if (isPinned) {
                        if (pendingOpenTimerRef.current !== null) {
                          window.clearTimeout(pendingOpenTimerRef.current);
                        }
                        pendingOpenTimerRef.current = window.setTimeout(() => {
                          pendingOpenTimerRef.current = null;
                          onOpenMember(member.memberId);
                        }, 220);
                        return;
                      }
                      onOpenMember(member.memberId);
                    }}
                  >
                    {/* State outer track */}
                    {isNeedsYou && (
                      <circle
                        r={r + 5}
                        fill="none"
                        stroke="var(--color-copper)"
                        strokeWidth={1.6}
                        className="constellation-halo"
                      />
                    )}
                    {isBooting && (
                      <circle
                        r={r + 4}
                        fill="none"
                        stroke="var(--color-signal)"
                        strokeWidth={1.4}
                        strokeDasharray="2 4.5"
                        className="constellation-spin-slow"
                      />
                    )}
                    {isActiveWorking && (
                      <circle
                        r={r + 4}
                        fill="none"
                        stroke="var(--color-signal)"
                        strokeWidth={1.8}
                        strokeDasharray={`${(outerCircumference * 0.28).toFixed(1)} ${outerCircumference.toFixed(1)}`}
                        strokeLinecap="round"
                        className="constellation-spin"
                      />
                    )}
                    {isPaused && (
                      <circle
                        r={r + 4}
                        fill="none"
                        stroke="var(--color-rose)"
                        strokeWidth={1.3}
                        strokeOpacity={0.65}
                      />
                    )}

                    {/* Disc body */}
                    <circle
                      r={r}
                      fill={
                        isNeedsYou
                          ? "var(--color-copper-wash)"
                          : isPaused
                            ? "var(--color-rose-wash)"
                            : "var(--color-raised)"
                      }
                      stroke={bezelColor}
                      strokeWidth={node.role === "coordinator" ? 1.8 : 1.5}
                      strokeDasharray={isRetired ? "3 3" : undefined}
                      opacity={isRetired ? 0.65 : 1}
                    />

                    {/* Role precision-instrument core */}
                    {node.role === "coordinator" && (
                      <g opacity={isRetired ? 0.55 : 1}>
                        <circle
                          r={innerR}
                          fill="none"
                          stroke="var(--color-line-strong)"
                          strokeWidth={0.9}
                        />
                        {/* 4 cardinal ticks */}
                        <line x1={0} y1={-innerR - 2} x2={0} y2={-innerR + 2.5} stroke={bezelColor} strokeWidth={1.1} />
                        <line x1={0} y1={innerR - 2.5} x2={0} y2={innerR + 2} stroke={bezelColor} strokeWidth={1.1} />
                        <line x1={-innerR - 2} y1={0} x2={-innerR + 2.5} y2={0} stroke={bezelColor} strokeWidth={1.1} />
                        <line x1={innerR - 2.5} y1={0} x2={innerR + 2} y2={0} stroke={bezelColor} strokeWidth={1.1} />
                        {/* Diamond reticle */}
                        <polygon
                          points="0,-7 7,0 0,7 -7,0"
                          fill="none"
                          stroke={isNeedsYou ? "var(--color-copper)" : "var(--color-ink-dim)"}
                          strokeWidth={1.1}
                        />
                        <circle
                          r={2.5}
                          fill={
                            isNeedsYou
                              ? "var(--color-copper)"
                              : isPaused
                                ? "var(--color-rose)"
                                : node.phase === "working"
                                  ? "var(--color-signal)"
                                  : "var(--color-ink-dim)"
                          }
                        />
                      </g>
                    )}

                    {node.role === "verifier" && (
                      <g opacity={isRetired ? 0.55 : 1}>
                        <circle
                          r={innerR}
                          fill="none"
                          stroke={isNeedsYou ? "var(--color-copper)" : "var(--color-iris)"}
                          strokeOpacity={0.5}
                          strokeWidth={1}
                        />
                        <path
                          d="M -5 0.5 L -1.5 4 L 5.5 -3.8"
                          fill="none"
                          stroke={isNeedsYou ? "var(--color-copper)" : "var(--color-iris)"}
                          strokeWidth={1.8}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </g>
                    )}

                    {node.role === "worker" && (
                      <g opacity={isRetired ? 0.55 : 1}>
                        <circle
                          r={innerR}
                          fill="none"
                          stroke="var(--color-line)"
                          strokeWidth={1.4}
                        />
                        {share > 0 && (
                          <circle
                            r={innerR}
                            fill="none"
                            stroke={
                              isNeedsYou
                                ? "var(--color-copper)"
                                : isPaused
                                  ? "var(--color-rose)"
                                  : "var(--color-signal-dim)"
                            }
                            strokeWidth={1.8}
                            strokeDasharray={`${(innerCircumference * share).toFixed(1)} ${innerCircumference.toFixed(1)}`}
                            strokeLinecap="round"
                            transform="rotate(-90)"
                          />
                        )}
                        {node.phase === "working" && (
                          <circle r={3.4} fill="var(--color-signal)" />
                        )}
                        {isNeedsYou && <circle r={3.4} fill="var(--color-copper)" />}
                        {node.phase === "standing-by" && (
                          <circle
                            r={3.4}
                            fill="none"
                            stroke="var(--color-ink-dim)"
                            strokeWidth={1.4}
                          />
                        )}
                        {isPaused && (
                          <g fill="var(--color-rose)">
                            <rect x={-3.5} y={-4} width={2.4} height={8} rx={0.6} />
                            <rect x={1.1} y={-4} width={2.4} height={8} rx={0.6} />
                          </g>
                        )}
                        {isRetired && (
                          <line
                            x1={-4.5}
                            y1={0}
                            x2={4.5}
                            y2={0}
                            stroke="var(--color-ink-faint)"
                            strokeWidth={1.5}
                            strokeLinecap="round"
                          />
                        )}
                      </g>
                    )}

                    {/* Needs-you alert badge */}
                    {isNeedsYou && (
                      <g transform={`translate(${(r * 0.72).toFixed(1)}, ${(-r * 0.72).toFixed(1)})`}>
                        <circle
                          r={6.5}
                          fill="var(--color-copper)"
                          stroke="var(--color-surface)"
                          strokeWidth={1.5}
                        />
                        <text
                          x={0}
                          y={3.2}
                          textAnchor="middle"
                          fontSize={9}
                          fontWeight={700}
                          fill="var(--color-void)"
                        >
                          !
                        </text>
                      </g>
                    )}

                    {/* Subtle pin marker */}
                    {isPinned && (
                      <circle
                        cx={(r * 0.76).toFixed(1)}
                        cy={(r * 0.76).toFixed(1)}
                        r={2.5}
                        fill="var(--color-ink-dim)"
                        stroke="var(--color-surface)"
                        strokeWidth={1}
                      />
                    )}

                    {/* Cartographic labels */}
                    <text
                      x={0}
                      y={r + 15}
                      textAnchor="middle"
                      fontSize={11}
                      fontWeight={500}
                      className="constellation-label font-mono"
                      fill={isRetired ? "var(--color-ink-faint)" : "var(--color-ink)"}
                    >
                      {`@${node.handle}`}
                    </text>
                    <text
                      x={0}
                      y={r + 28}
                      textAnchor="middle"
                      fontSize={10}
                      className="constellation-label"
                      fill={
                        isNeedsYou
                          ? "var(--color-copper)"
                          : isPaused
                            ? "var(--color-rose)"
                            : "var(--color-ink-dim)"
                      }
                    >
                      {subLabel}
                    </text>
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Speech Bubbles HTML Overlay */}
          <div
            data-constellation-bubbles
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            {bubbles.map((b) => (
              <button
                key={`bubble-${b.speakerKey}-${b.post.seq}`}
                type="button"
                data-constellation-bubble={b.speakerKey}
                style={{ left: b.x, top: b.y, width: b.w }}
                onClick={() => {
                  setSelectedPostSeq(b.post.seq);
                  triggerPostPulses(b.post);
                }}
                onMouseEnter={() => setHoveredPostSeq(b.post.seq)}
                onMouseLeave={() =>
                  setHoveredPostSeq((cur) => (cur === b.post.seq ? null : cur))
                }
                className={`pointer-events-auto absolute rounded-md border px-2 py-1 text-left shadow-sm transition-colors ${
                  b.fresh
                    ? "border-signal/45 bg-raised/95 hover:border-signal"
                    : "border-line-strong bg-raised/92 hover:border-ink-dim"
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="truncate font-mono text-ink-dim">
                    {`#${b.post.seq} → ${formatTargets(b.post)}`}
                  </span>
                  {b.fresh && (
                    <span
                      aria-hidden="true"
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-signal"
                    />
                  )}
                </div>
                <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink">
                  {constellationPostPreview(b.post.body, 90)}
                </p>
              </button>
            ))}
          </div>

          {/* Bottom-left Legend */}
          <div className="pointer-events-none absolute bottom-2 left-2.5 z-10 flex items-center gap-2.5 rounded border border-line bg-raised/90 px-2 py-0.5 text-[10px] text-ink-faint">
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-signal" />
              Working
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-copper" />
              Needs you
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-iris" />
              Steer
            </span>
            <span className="hidden @min-[520px]:inline">· drag nodes · dbl-click to snap</span>
          </div>
        </div>

        {/* Docked Side Ticker */}
        <aside
          aria-label="Swarm live ticker"
          className="flex min-h-0 flex-col overflow-hidden bg-sunken/40"
        >
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
                Live ticker
              </span>
              <span className="rounded bg-raised px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-dim">
                {tickerPosts.length}
              </span>
            </div>
            <div
              role="group"
              aria-label="Ticker filter"
              className="inline-flex items-center gap-0.5 rounded border border-line bg-surface p-0.5"
            >
              {(["all", "milestones"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={tickerFilter === f}
                  onClick={() => setTickerFilter(f)}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-medium capitalize transition-colors ${
                    tickerFilter === f
                      ? "bg-hover text-ink"
                      : "text-ink-dim hover:text-ink"
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>

          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            {unseenCount > 0 && (
              <button
                type="button"
                onClick={jumpTickerToTop}
                className="absolute top-2 left-1/2 z-10 -translate-x-1/2 rounded-full border border-signal/40 bg-raised px-2.5 py-0.5 text-[11px] font-medium text-signal shadow-sm hover:bg-hover"
              >
                {`${unseenCount} new`}
              </button>
            )}

            <div
              ref={tickerListRef}
              onScroll={handleTickerScroll}
              className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2"
            >
              {tickerPosts.length === 0 ? (
                <Empty
                  title={
                    effectiveLockedEdge !== null
                      ? "No posts on this channel"
                      : tickerFilter === "milestones"
                        ? "No milestones yet"
                        : "No board posts"
                  }
                  hint={
                    effectiveLockedEdge !== null
                      ? "Clear the channel filter to see the full swarm feed."
                      : undefined
                  }
                />
              ) : (
                tickerPosts.map((post) => {
                  const isSelected = selectedPostSeq === post.seq;
                  const fromLabel =
                    post.fromMemberId === null ? "You" : `@${post.fromHandle}`;
                  return (
                    <button
                      key={post.seq}
                      type="button"
                      data-constellation-ticker-post={post.seq}
                      onMouseEnter={() => setHoveredPostSeq(post.seq)}
                      onMouseLeave={() =>
                        setHoveredPostSeq((cur) => (cur === post.seq ? null : cur))
                      }
                      onClick={() => {
                        setSelectedPostSeq(post.seq);
                        triggerPostPulses(post);
                      }}
                      className={`block w-full rounded border border-l-[2.5px] px-2 py-1.5 text-left transition-colors ${tickerBorderClass(post.kind)} ${
                        isSelected
                          ? "border-signal/60 bg-hover/80"
                          : "border-line bg-raised/80 hover:border-line-strong hover:bg-raised"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[10px]">
                        <span className="min-w-0 truncate font-mono text-ink-mid">
                          <span className="text-ink-faint">{`#${post.seq} `}</span>
                          <span className="font-medium text-ink">{fromLabel}</span>
                          <span className="text-ink-faint"> → </span>
                          <span>{formatTargets(post)}</span>
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-ink-faint">
                          {elapsedLabel(post.createdAtMs - meta.createdAtMs)}
                        </span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-ink-dim">
                        {constellationPostPreview(post.body, 140)}
                      </p>
                    </button>
                  );
                })
              )}
            </div>
          </div>
          {selectedPost !== null && (
            <div
              data-constellation-post-inspector
              className="flex max-h-[52%] shrink-0 flex-col gap-1.5 overflow-y-auto border-t border-line bg-surface p-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-ink-faint">
                  {`Post #${selectedPost.seq}`}
                </span>
                <IconButton
                  label="Close post inspector"
                  onClick={() => setSelectedPostSeq(null)}
                >
                  <IconClose className="size-3.5" />
                </IconButton>
              </div>
              <SwarmPostCard post={selectedPost} expanded collapsible={false} />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
