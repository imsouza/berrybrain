"use client";

import { acknowledgeManualInsight, pendingManualInsights } from "@/lib/manual-insight-highlight";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback, type RefObject } from "react";
import {
  select,
  zoom as d3Zoom,
  zoomIdentity,
  zoomTransform,
  type SimulationNodeDatum,
  type ZoomBehavior,
} from "d3";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { COLLISION_PADDING, VELOCITY_DECAY, type PhysicsEdge, type PhysicsNode } from "@/lib/graph-physics";
import type { LayoutUpdate } from "./graph-layout.worker";
import { AgentSprite } from "./agents/agent-sprite";

type GNode = {
  id: string;
  recordId?: number;
  type: string;
  label: string;
  title?: string;
  summary?: string;
  path?: string;
  folder?: string;
  source?: string;
  sourceId?: number;
  sourceNoteIds?: number[];
  connectionsCount?: number;
  status?: string;
  confidence?: number;
  confidenceInterval?: { score?: number | null; lower?: number | null; upper?: number | null; sampleSize?: number; method?: string };
  createdBy?: string;
  createdByModel?: string;
  semanticState?: string;
  semanticStatus?: string;
  semanticProfileVersion?: number;
  clusterId?: number | null;
  colorId?: string;
  colorConfidence?: number;
  colorReason?: string;
  ontology?: { class?: string; canonicalLabel?: string };
};
type GEdge = {
  id?: number;
  source: string;
  target: string;
  type: string;
  label?: string;
  confidence?: number;
  confidenceInterval?: { lower?: number | null; upper?: number | null };
  reason?: string;
  evidence?: string[];
  sourceNoteIds?: number[];
  status?: string;
  provider?: string;
  model?: string;
};

const COLORS = {
  note: { fill: "#CC4168", border: "#B33654", label: "#1D1B18" },
  concept: { fill: "#D98A00", border: "#9B6200", label: "#1D1B18" },
  topic: { fill: "#96B55C", border: "#7FA04A", label: "#1D1B18" },
  entity: { fill: "#2E9D68", border: "#1E714A", label: "#1D1B18" },
  context: { fill: "#8B6F9F", border: "#5E3C7A", label: "#1D1B18" },
  gap: { fill: "#B85C4A", border: "#7B3429", label: "#1D1B18" },
  insight: { fill: "#4F7CCB", border: "#2E4F8F", label: "#1D1B18" },
  tag: { fill: "#6FAF2A", border: "#4D7F1D", label: "#1D1B18" },
  source: { fill: "#4A8F6A", border: "#2F684B", label: "#1D1B18" },
  attachment: { fill: "#6B8FAF", border: "#466984", label: "#1D1B18" },
  orphan: { fill: "#F4E6D8", border: "#B89B82", label: "#6B4A2D" },
  selected: { fill: "#CC4168", border: "#1D1B18", glow: "rgba(204,65,104,0.3)" },
  central: { fill: "#CC4168", border: "#B33654", label: "#1D1B18" },
};
type NodeColorKey = keyof typeof COLORS;

const EDGE_COLORS: Record<string, string> = {
  references: "#3C8F5A", derived_from: "#4F7CCB", mentions: "#96B55C",
  about: "#D98A00", supports: "#4A8F6A", contradicts: "#B85C4A",
  contrasts_with: "#8B6F9F", same_as: "#B85C4A", example_of: "#4A8F6A",
  applies_to: "#9F6B4A", prerequisite_for: "#3C8F5A", broader: "#557A95",
  narrower: "#557A95", instance_of: "#2E9D68", part_of: "#6B4A2D",
  attached_to: "#7A6F64", contextualizes: "#D98A00", related: "#6B4A2D", default: "#B89B82",
};
const SYMMETRIC_EDGES = new Set(["same_as", "contrasts_with", "related"]);

function edgeColor(type: string): string {
  if (EDGE_COLORS[type]) return EDGE_COLORS[type];
  let hash = 2166136261;
  for (const character of type || "connection") {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `hsl(${Math.abs(hash) % 360} 48% 46%)`;
}

function humanEdgeType(type: string) {
  return (type || "related").replaceAll("_", " ");
}

function formatTooltipConfidence(value: unknown, method?: string) {
  if (method === "not_applicable") return "Not applicable";
  if (method === "empirical-bernstein-bounded-signals-v1") return "Needs recalculation";
  if (typeof value !== "number" || !Number.isFinite(value)) return "Not evaluated";
  const normalized = value > 1 ? value / 100 : value;
  return `${Math.round(normalized * 100)}%`;
}

type NodeShape =
  | "circle"
  | "square"
  | "diamond"
  | "hexagon"
  | "triangle"
  | "inverted-triangle"
  | "rect"
  | "pill"
  | "octagon"
  | "parallelogram"
  | "chevron"
  | "tag"
  | "stack"
  | "kite";

function normalizedNodeType(type: string) {
  return (type || "note").toLowerCase();
}

function nodeShape(type: string): NodeShape {
  const value = normalizedNodeType(type);
  if (value === "vault") return "square";
  if (value === "concept") return "diamond";
  if (value === "topic") return "hexagon";
  if (value === "entity") return "triangle";
  if (value === "context") return "pill";
  if (value === "gap") return "inverted-triangle";
  if (value === "insight") return "rect";
  if (value === "attachment") return "octagon";
  if (value === "source") return "parallelogram";
  if (value === "study_path") return "chevron";
  if (value === "cluster") return "stack";
  if (value === "tag") return "tag";
  return "circle";
}

function pathNodeShape(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, shape: NodeShape) {
  ctx.beginPath();
  if (shape === "circle") {
    ctx.arc(x, y, r, 0, Math.PI * 2);
    return;
  }
  if (shape === "square") {
    ctx.rect(x - r * 0.9, y - r * 0.9, r * 1.8, r * 1.8);
    return;
  }
  if (shape === "rect") {
    roundedRectPath(ctx, x - r * 1.28, y - r * 0.8, r * 2.56, r * 1.6, Math.max(4, r * 0.22));
    return;
  }
  if (shape === "pill") {
    roundedRectPath(ctx, x - r * 1.45, y - r * 0.72, r * 2.9, r * 1.44, r * 0.72);
    return;
  }
  if (shape === "stack") {
    roundedRectPath(ctx, x - r * 1.15, y - r * 0.78, r * 2.3, r * 1.56, Math.max(3, r * 0.18));
    ctx.moveTo(x - r * 0.92, y - r * 0.42);
    ctx.lineTo(x + r * 0.92, y - r * 0.42);
    ctx.moveTo(x - r * 0.92, y + r * 0.42);
    ctx.lineTo(x + r * 0.92, y + r * 0.42);
    return;
  }
  const points: Array<[number, number]> = [];
  if (shape === "parallelogram") {
    points.push([x - r * 1.18, y + r * 0.78], [x - r * 0.68, y - r * 0.78], [x + r * 1.18, y - r * 0.78], [x + r * 0.68, y + r * 0.78]);
  } else if (shape === "chevron") {
    points.push([x - r * 1.25, y - r * 0.95], [x + r * 0.35, y - r * 0.95], [x + r * 1.25, y], [x + r * 0.35, y + r * 0.95], [x - r * 1.25, y + r * 0.95], [x - r * 0.35, y]);
  } else if (shape === "tag") {
    points.push([x - r * 1.1, y - r * 0.82], [x + r * 0.58, y - r * 0.82], [x + r * 1.18, y], [x + r * 0.58, y + r * 0.82], [x - r * 1.1, y + r * 0.82]);
  } else if (shape === "kite") {
    points.push([x, y - r * 1.3], [x + r * 0.98, y - r * 0.12], [x, y + r * 0.9], [x - r * 0.98, y - r * 0.12]);
  } else if (shape === "diamond") {
    points.push([x, y - r * 1.18], [x + r * 1.18, y], [x, y + r * 1.18], [x - r * 1.18, y]);
  } else if (shape === "triangle") {
    points.push([x, y - r * 1.2], [x + r * 1.12, y + r * 0.82], [x - r * 1.12, y + r * 0.82]);
  } else if (shape === "inverted-triangle") {
    points.push([x - r * 1.12, y - r * 0.82], [x + r * 1.12, y - r * 0.82], [x, y + r * 1.2]);
  } else {
    const sides = shape === "octagon" ? 8 : 6;
    const offset = shape === "octagon" ? Math.PI / 8 : Math.PI / 6;
    for (let i = 0; i < sides; i += 1) {
      const angle = offset + (i * Math.PI * 2) / sides;
      points.push([x + Math.cos(angle) * r * 1.08, y + Math.sin(angle) * r * 1.08]);
    }
  }
  points.forEach(([px, py], index) => index === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py));
  ctx.closePath();
}

function roundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function shortNodeLabel(label: string) {
  return (label || "").trim();
}

function nodeRadius(node: GNode, degree: number) {
  // Network-visualization sizing: compact, degree-aware and independent from
  // label length. Labels are disclosed on demand instead of inflating nodes.
  const base = node.type === "note" ? 4.8 : 4.2;
  return Math.max(4, Math.min(11, base + Math.log2(Math.max(1, degree + 1)) * 1.05));
}

type GraphTheme = { dark: boolean; background: string; foreground: string };

function readGraphTheme(): GraphTheme {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  return {
    dark: root.getAttribute("data-theme") === "dark",
    background: style.getPropertyValue("--color-background").trim() || "#FAF8F5",
    foreground: style.getPropertyValue("--color-foreground").trim() || "#1D1B18",
  };
}

type LabelBox = { left: number; right: number; top: number; bottom: number };

const LABEL_HEIGHT = 15;

/**
 * Write one label in screen pixels, under its node or beside it.
 * Returns false when there is no free place: a hidden label is better than one
 * that covers another label or a node.
 */
function drawNodeLabel(
  ctx: CanvasRenderingContext2D,
  label: string,
  x: number,
  y: number,
  radius: number,
  taken: LabelBox[],
  covers: (box: LabelBox) => boolean,
  theme: GraphTheme,
  { strong, required }: { strong: boolean; required: boolean },
): boolean {
  ctx.font = `${strong ? 600 : 500} ${strong ? 12 : 11}px Inter, system-ui, sans-serif`;
  const width = ctx.measureText(label).width;
  const places: Array<[number, number]> = [
    [x - width / 2, y + radius + 5],
    [x + radius + 6, y - LABEL_HEIGHT / 2],
    [x - radius - 6 - width, y - LABEL_HEIGHT / 2],
    [x - width / 2, y - radius - 5 - LABEL_HEIGHT],
  ];
  const boxes = places.map(([left, top]) => ({
    left: left - 3, right: left + width + 3, top: top - 1, bottom: top + LABEL_HEIGHT + 1,
  }));
  const free = boxes.findIndex((box) => !taken.some((other) => (
    box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top
  )) && !covers(box));
  if (free < 0 && !required) return false;
  const index = Math.max(0, free);
  const [left, top] = places[index];
  taken.push(boxes[index]);
  ctx.lineWidth = 4;
  ctx.strokeStyle = theme.background;
  ctx.strokeText(label, left, top + LABEL_HEIGHT / 2);
  ctx.fillStyle = theme.foreground;
  ctx.fillText(label, left, top + LABEL_HEIGHT / 2);
  return true;
}

function shortened(label: string, limit: number) {
  return label.length > limit ? `${label.slice(0, limit - 1).trimEnd()}…` : label;
}

/** Places, around the origin, of the layouts that do not use physics. */
function arrangeNodes(
  nodes: GNode[],
  degrees: Map<string, number>,
  mode: "radial" | "type" | "connections",
): Map<string, [number, number]> {
  const spacing = 34;
  const places = new Map<string, [number, number]>();
  const byDegree = (a: GNode, b: GNode) => (degrees.get(b.id) || 0) - (degrees.get(a.id) || 0);
  const kind = (node: GNode) => `${node.type}:${node.colorId || ""}`;
  if (mode === "radial") {
    const ordered = [...nodes].sort((a, b) => kind(a).localeCompare(kind(b)) || byDegree(a, b));
    const radius = Math.max(140, (ordered.length * spacing) / (2 * Math.PI));
    ordered.forEach((node, index) => {
      const angle = (2 * Math.PI * index) / Math.max(1, ordered.length) - Math.PI / 2;
      places.set(node.id, [radius * Math.cos(angle), radius * Math.sin(angle)]);
    });
    return places;
  }
  if (mode === "connections") {
    // The most connected nodes in the center, the others in even circles.
    const ordered = [...nodes].sort(byDegree);
    let index = 0;
    for (let ring = 0; index < ordered.length; ring += 1) {
      const radius = ring * spacing * 1.35;
      const count = Math.min(
        ordered.length - index,
        ring === 0 ? 1 : Math.max(1, Math.floor((2 * Math.PI * radius) / spacing)),
      );
      for (let step = 0; step < count; step += 1) {
        const angle = (2 * Math.PI * step) / count - Math.PI / 2 + ring * 0.4;
        places.set(ordered[index + step].id, [radius * Math.cos(angle), radius * Math.sin(angle)]);
      }
      index += count;
    }
    return places;
  }
  const groups = new Map<string, GNode[]>();
  for (const node of nodes) groups.set(node.type, [...(groups.get(node.type) || []), node]);
  const blocks = [...groups.entries()]
    .sort(([a, first], [b, second]) => second.length - first.length || a.localeCompare(b))
    .map(([, members]) => ({
      members: members.sort((a, b) => kind(a).localeCompare(kind(b)) || byDegree(a, b)),
      columns: Math.max(1, Math.ceil(Math.sqrt(members.length * 0.7))),
    }));
  const gap = spacing * 1.6;
  const total = blocks.reduce((sum, block) => sum + (block.columns - 1) * spacing, 0) + gap * (blocks.length - 1);
  let left = -total / 2;
  for (const { members, columns } of blocks) {
    const rows = Math.ceil(members.length / columns);
    members.forEach((node, index) => {
      places.set(node.id, [
        left + (index % columns) * spacing,
        (Math.floor(index / columns) - (rows - 1) / 2) * spacing,
      ]);
    });
    left += (columns - 1) * spacing + gap;
  }
  return places;
}

interface LN extends SimulationNodeDatum {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  node: GNode;
  /** Where the physics wants the node. The drawing moves there smoothly. */
  targetX?: number;
  targetY?: number;
}

// Up to this size the canvas is drawn again at each step of a zoom.
const LIVE_REDRAW_NODES = 1_500;
const FOCUS_FADE_MS = 160;
const DIMMED = 0.16;
/** What the buttons over the graph can ask the camera to do. */
export type GraphCamera = { zoomBy: (factor: number) => void; fit: () => void };
export type GraphLayoutMode = "brain" | "radial" | "type" | "connections";

type GraphPaletteColor = {
  colorId: string;
  lightHex: string;
  darkHex: string;
  border: string;
  text: string;
  namespace: "semantic" | "vault" | "pending";
  label?: string;
  nodeCount?: number;
  active?: boolean;
};

type GraphData = {
  nodes: GNode[];
  edges: GEdge[];
  stats: Record<string, unknown>;
  graphVersion?: number;
  palette?: Record<string, GraphPaletteColor>;
  /** The nodes are shown first; the connections follow in their own pages. */
  edgesPending?: boolean;
};

// Private graph data stays in memory for the current tab only. Route changes can
// revalidate by graph version without downloading the full graph again.
const graphDataCache = new Map<string, GraphData>();

async function fetchGraphResource(
  input: string,
  timeoutMs = 8_000,
  retries = 1,
  signal?: AbortSignal,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(input, { signal: controller.signal });
      // Keep the deadline active while downloading the body, not only headers.
      const body = await response.arrayBuffer();
      return new Response(body, { status: response.status, headers: response.headers });
    } catch (error) {
      signal?.throwIfAborted();
      lastError = error;
    } finally {
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Graph request failed");
}

export function useGraphData(apiUrl: string, enabled = true) {
  const initialData = apiUrl === "__demo__" ? null : graphDataCache.get(apiUrl) || null;
  const [data, setData] = useState<GraphData | null>(initialData);
  const dataRef = useRef<GraphData | null>(initialData);
  const [error, setError] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    if (apiUrl === "__demo__") {
      const demo = { nodes: [], edges: [], stats: {} };
      dataRef.current = demo;
      setData(demo);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    const readGraph = (url: string, timeout = 8_000, retries = 1) =>
      fetchGraphResource(url, timeout, retries, controller.signal);
    function publish(next: GraphData) {
      if (cancelled) return;
      dataRef.current = next;
      graphDataCache.set(apiUrl, next);
      setData(next);
    }
    async function loadMetadata() {
      const [summaryResponse, paletteResponse] = await Promise.all([
        readGraph(`${apiUrl}/api/v1/graph/summary?includeProvisional=true`, 10_000),
        // Without it the nodes lose the colour of their subject.
        readGraph(`${apiUrl}/api/v1/graph/palette`, 10_000).catch(() => null),
      ]);
      if (!summaryResponse.ok) throw new Error("Graph summary unavailable");
      const summary = await summaryResponse.json();
      const stats = {
        ...summary,
        orphan_count: summary.orphan_count ?? summary.orphans ?? 0,
      };
      const palettePayload = paletteResponse?.ok ? await paletteResponse.json() : { colors: [] };
      const palette = Object.fromEntries(
        (palettePayload.colors || []).map((color: GraphPaletteColor) => [color.colorId, color]),
      );
      return { stats, palette };
    }
    async function loadFullGraph() {
        // Start metadata in parallel. Nodes need not wait for palette/summary.
        const metadataPromise = loadMetadata().catch(() => ({ stats: {}, palette: {} }));
        const stats: Record<string, unknown> = dataRef.current?.stats || {};
        const palette: Record<string, GraphPaletteColor> = dataRef.current?.palette || {};
        const nodes: GNode[] = [];
        let nodeCursor: number | null = 0;
        let publishedInitialNodes = false;
        while (nodeCursor !== null && !cancelled) {
          const limit = publishedInitialNodes ? 2_000 : 500;
          const response = await readGraph(
            `${apiUrl}/api/v1/graph/nodes?cursor=${nodeCursor}&limit=${limit}&includeProvisional=true`,
            12_000,
          );
          if (!response.ok) throw new Error("Graph nodes unavailable");
          const page: { nodes?: GNode[]; nextCursor: number | null; graphVersion?: number } = await response.json();
          nodes.push(...(page.nodes || []));
          nodeCursor = page.nextCursor;
          if (!publishedInitialNodes) {
            publishedInitialNodes = true;
            publish({ nodes: [...nodes], edges: [], stats, graphVersion: page.graphVersion, palette, edgesPending: true });
          }
        }
        const edges: GEdge[] = [];
        let edgeCursor: number | null = 0;
        let publishedInitialEdges = false;
        while (edgeCursor !== null && !cancelled) {
          const response = await readGraph(
            `${apiUrl}/api/v1/graph/edges?cursor=${edgeCursor}&limit=1000&includeProvisional=true&compact=true`,
            15_000,
          );
          if (!response.ok) throw new Error("Graph edges unavailable");
          const page: { edges?: GEdge[]; nextCursor: number | null; graphVersion?: number } = await response.json();
          edges.push(...(page.edges || []));
          edgeCursor = page.nextCursor;
          if (!publishedInitialEdges || edgeCursor === null) {
            publishedInitialEdges = true;
            publish({ nodes, edges: [...edges], stats, graphVersion: page.graphVersion, palette });
          }
        }
        const metadata = await metadataPromise;
        if (dataRef.current) publish({ ...dataRef.current, ...metadata });
    }
    async function loadDelta(previous: GraphData): Promise<boolean> {
      if (previous.graphVersion === undefined) return false;
      const response = await readGraph(
        `${apiUrl}/api/v1/graph/delta?since_version=${previous.graphVersion}&includeProvisional=true`,
        3_000,
        0,
      );
      if (!response.ok) return false;
      const delta: {
        graphVersion: number;
        nodes?: GNode[];
        requiresEdgeRefresh?: boolean;
        requiresFullRefresh?: boolean;
        nodeCount?: number;
        edgeCount?: number;
      } = await response.json();
      const merged = new Map(previous.nodes.map((node) => [node.id, node]));
      for (const node of delta.nodes || []) merged.set(node.id, node);
      if (
        delta.requiresFullRefresh ||
        delta.requiresEdgeRefresh ||
        delta.nodeCount !== merged.size ||
        delta.edgeCount !== previous.edges.length
      ) return false;
      const { stats, palette } = await loadMetadata();
      publish({
        nodes: [...merged.values()],
        edges: previous.edges,
        stats,
        graphVersion: delta.graphVersion,
        palette,
      });
      return true;
    }
    async function loadGraph() {
      setError(false);
      try {
        const previous = dataRef.current;
        const updatedByDelta = previous
          ? await loadDelta(previous).catch(() => false)
          : false;
        if (!updatedByDelta) await loadFullGraph();
      } catch {
        // A timed-out paginated read must not trigger a heavier full-graph read.
        if (!cancelled) setError(true);
      }
    }
    loadGraph();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiUrl, reloadVersion, enabled]);
  const reload = useCallback(() => {
    if (apiUrl === "__demo__") return;
    setReloadVersion((value) => value + 1);
  }, [apiUrl]);
  return { data, error, reload };
}

function tooltipCtx(g: { nodes: GNode[]; edges: GEdge[] }) {
  const info = new Map<string, any>();
  for (const n of g.nodes) info.set(n.id, { ...n, degree: 0, edgeTypes: [] as string[], relations: [] as any[] });
  for (const e of g.edges) {
    const s = info.get(e.source), t = info.get(e.target);
    if (s) {
      s.degree++;
      if (!s.edgeTypes.includes(e.type)) s.edgeTypes.push(e.type);
      if (s.relations.length < 3) s.relations.push({ direction: "out", type: e.type, peer: t?.label || e.target, reason: e.reason, confidence: e.confidenceInterval?.lower ?? e.confidence });
    }
    if (t) {
      t.degree++;
      if (!t.edgeTypes.includes(e.type)) t.edgeTypes.push(e.type);
      if (t.relations.length < 3) t.relations.push({ direction: "in", type: e.type, peer: s?.label || e.source, reason: e.reason, confidence: e.confidenceInterval?.lower ?? e.confidence });
    }
  }
  return info;
}

export function GraphCanvas({
  data, onNavigate, onSelect, onOpen, selectedId, highlightedIds = [], manualInsightScope, showFilteredLabels = false, zoom, setZoom, pan, setPan, layoutMode = "brain", cameraRef,
}: {
  data: {
    nodes: GNode[];
    edges: GEdge[];
    palette?: Record<string, GraphPaletteColor>;
    graphVersion?: number;
    edgesPending?: boolean;
  };
  onNavigate?: (path: string) => void;
  onSelect?: (id: string | null) => void;
  onOpen?: (id: string) => void;
  selectedId: string | null;
  highlightedIds?: string[];
  manualInsightScope?: string;
  showFilteredLabels?: boolean;
  zoom: number; setZoom: (z: number) => void;
  pan: { x: number; y: number }; setPan: (p: { x: number; y: number }) => void;
  layoutMode?: GraphLayoutMode;
  cameraRef?: RefObject<GraphCamera | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<LN[]>([]);
  const layoutByIdRef = useRef<Map<string, LN>>(new Map());
  const spatialIndexRef = useRef<Map<string, LN[]>>(new Map());
  const dragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, nodeIdx: -1, vx: 0, vy: 0, lastT: 0 });
  const suppressClickUntilRef = useRef(0);
  const layoutWorkerRef = useRef<Worker | null>(null);
  const initialWorkerSettledRef = useRef(false);
  const zoomBehaviorRef = useRef<ZoomBehavior<HTMLCanvasElement, unknown> | null>(null);
  const fitGraphRef = useRef<((duration?: number) => void) | null>(null);
  const userMovedCameraRef = useRef(false);
  const cameraAnimatingRef = useRef(false);
  const cameraCommitTimerRef = useRef(0);
  const onOpenRef = useRef(onOpen);
  const selectedIdRef = useRef(selectedId);
  const pendingOpenNodeRef = useRef<LN | null>(null);
  const viewRef = useRef({ zoom, pan });
  const renderedViewRef = useRef({ zoom, pan });
  const [renderRevision, setRenderRevision] = useState(0);
  /** True while a graph with no known positions is being arranged: it is shown only once it is in place. */
  const [arranging, setArranging] = useState(true);
  const drawRef = useRef<(() => void) | null>(null);
  const drawFrameRef = useRef(0);
  const focusFadeRef = useRef<{ previous: Set<string>; current: Set<string>; startedAt: number }>({
    previous: new Set(), current: new Set(), startedAt: 0,
  });
  const requestDraw = useCallback(() => {
    if (drawFrameRef.current) return;
    drawFrameRef.current = requestAnimationFrame(() => {
      drawFrameRef.current = 0;
      drawRef.current?.();
    });
  }, []);
  useEffect(() => () => {
    cancelAnimationFrame(drawFrameRef.current);
    drawFrameRef.current = 0;
  }, []);
  useEffect(() => {
    const observer = new MutationObserver(requestDraw);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, [requestDraw]);
  useEffect(() => {
    // A new panel size needs a new canvas, not a stretched one.
    if (!containerRef.current) return;
    const observer = new ResizeObserver(requestDraw);
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [requestDraw]);
  const [tooltip, setTooltip] = useState<{ x: number; y: number; n: any } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const W = 6000, H = 6000;
  const knownNodes = useRef<Set<string>>(new Set());
  const freshNodes = useRef<Map<string, number>>(new Map()); // id → added timestamp
  const manualNodes = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") setRenderRevision(value => value + 1); };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  useEffect(() => {
    if (manualInsightScope === undefined) return;
    const pending = new Set(pendingManualInsights(manualInsightScope));
    manualNodes.current = new Map(data.nodes
      .filter(node => node.type === "insight" && node.sourceId && pending.has(node.sourceId))
      .map(node => [node.id, node.sourceId!]));
    setRenderRevision(value => value + 1);
  }, [data.nodes, manualInsightScope]);

  const tctx = useRef<Map<string, any>>(new Map());
  useEffect(() => {
    tctx.current = tooltipCtx({ nodes: data.nodes, edges: data.edges });
  }, [data.nodes, data.edges]);
  useEffect(() => { onOpenRef.current = onOpen; }, [onOpen]);
  useLayoutEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);
  useLayoutEffect(() => { viewRef.current = { zoom, pan }; }, [pan, zoom]);
  const highlighted = useMemo(() => new Set(highlightedIds), [highlightedIds]);
  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const node of data.nodes) map.set(node.id, new Set());
    for (const edge of data.edges) {
      map.get(edge.source)?.add(edge.target);
      map.get(edge.target)?.add(edge.source);
    }
    return map;
  }, [data.nodes, data.edges]);
  const focusRoots = useMemo(
    () => new Set([selectedId, hoveredId].filter((value): value is string => Boolean(value))),
    [hoveredId, selectedId],
  );
  const focusId = selectedId || hoveredId;
  const focusedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const root of focusRoots) {
      ids.add(root);
      for (const neighbor of adjacency.get(root) || []) ids.add(neighbor);
    }
    return ids;
  }, [adjacency, focusRoots]);
  const layoutStorageKey = `bb_graph_layout:stable:${layoutMode || "brain"}`;

  useEffect(() => {
    if (!selectedId || !containerRef.current) return;
    const pendingNode = pendingOpenNodeRef.current;
    const shouldOpen = pendingNode?.node.id === selectedId;
    const node = layoutByIdRef.current.get(selectedId)
      || (shouldOpen ? pendingNode : undefined);
    if (!node) {
      if (!shouldOpen) return;
      const fallbackTimer = window.setTimeout(
        () => onOpenRef.current?.(selectedId),
        650,
      );
      return () => window.clearTimeout(fallbackTimer);
    }
    userMovedCameraRef.current = true;
    const currentZoom = viewRef.current.zoom;
    const targetZoom = Math.max(1.8, Math.min(3.2, currentZoom < 1.8 ? 2.15 : currentZoom * 1.28));
    const canvas = canvasRef.current;
    const behavior = zoomBehaviorRef.current;
    const viewport = containerRef.current.getBoundingClientRect();
    if (canvas && behavior) {
      const target = zoomIdentity
        .translate(viewport.width / 2, viewport.height / 2)
        .scale(targetZoom)
        .translate(-node.x, -node.y);
      const selection = select<HTMLCanvasElement, unknown>(canvas).interrupt();
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        cameraAnimatingRef.current = false;
        selection.call(behavior.transform, target);
        pendingOpenNodeRef.current = null;
        if (shouldOpen) onOpenRef.current?.(selectedId);
      } else {
        cameraAnimatingRef.current = true;
        let completed = false;
        let fallbackTimer = 0;
        const finish = () => {
          if (completed) return;
          completed = true;
          if (fallbackTimer) window.clearTimeout(fallbackTimer);
          cameraAnimatingRef.current = false;
          pendingOpenNodeRef.current = null;
          if (shouldOpen) onOpenRef.current?.(selectedId);
        };
        fallbackTimer = window.setTimeout(finish, 650);
        selection
          .transition()
          .duration(480)
          .on("end", finish)
          .on("interrupt", finish)
          .call(behavior.transform, target);
      }
      return;
    }
    setZoom(targetZoom);
    setPan({ x: (W / 2 - node.x) * targetZoom, y: (H / 2 - node.y) * targetZoom });
    pendingOpenNodeRef.current = null;
    if (shouldOpen) onOpenRef.current?.(selectedId);
  }, [data.nodes, selectedId, setPan, setZoom]);

  useEffect(() => {
    const clearFocus = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setHoveredId(null);
      onSelect?.(null);
    };
    window.addEventListener("keydown", clearFocus);
    return () => window.removeEventListener("keydown", clearFocus);
  }, [onSelect]);

  const persistLayout = useCallback(() => {
    try {
      const positions = Object.fromEntries(
        layoutRef.current.map((node) => [node.node.id, [node.x, node.y, node.fx != null && node.fy != null ? 1 : 0]]),
      );
      sessionStorage.setItem(layoutStorageKey, JSON.stringify(positions));
      sessionStorage.setItem(`${layoutStorageKey}:edges`, String(data.edges.length));
    } catch {
      // Storage can be unavailable or full; layout persistence is an optimization.
    }
  }, [layoutStorageKey, data.edges.length]);

  const initLayout = useCallback(() => {
    const now = performance.now();
    if (knownNodes.current.size === 0) {
      // First render — consider all nodes existing, don't pulse
      for (const node of data.nodes) {
        knownNodes.current.add(node.id);
      }
    } else {
      const addedCount = data.nodes.reduce(
        (count, node) => count + (knownNodes.current.has(node.id) ? 0 : 1),
        0,
      );
      const shouldPulseAddedNodes = addedCount <= 200;
      for (const node of data.nodes) {
        if (shouldPulseAddedNodes && !knownNodes.current.has(node.id)) {
          freshNodes.current.set(node.id, now);
        }
      }
    }
    for (const id of freshNodes.current.keys()) {
      if (now - (freshNodes.current.get(id) || now) > 4000) {
        freshNodes.current.delete(id);
      }
    }
    knownNodes.current = new Set(data.nodes.map((n) => n.id));
    const degrees = new Map<string, number>();
    for (const node of data.nodes) degrees.set(node.id, 0);
    for (const edge of data.edges) {
      degrees.set(edge.source, (degrees.get(edge.source) || 0) + 1);
      degrees.set(edge.target, (degrees.get(edge.target) || 0) + 1);
    }
    const arranged = layoutMode === "brain"
      ? new Map<string, [number, number]>()
      : arrangeNodes(data.nodes, degrees, layoutMode);

    let storedPositions = new Map<string, [number, number, number?]>();
    try {
      const stored = JSON.parse(sessionStorage.getItem(layoutStorageKey) || "{}") as Record<string, [number, number, number?]>;
      storedPositions = new Map(Object.entries(stored));
    } catch {
      storedPositions = new Map();
    }
    const layout: LN[] = data.nodes.map((n, i) => {
      const angle = i * 2.399963229728653;
      const degree = degrees.get(n.id) || n.connectionsCount || 0;
      const r = nodeRadius(n, degree);
      const stored = storedPositions.get(n.id);
      if (stored && Number.isFinite(stored[0]) && Number.isFinite(stored[1])) {
        return { x: stored[0], y: stored[1], vx: 0, vy: 0, r, node: n,
          ...(stored[2] === 1 ? { fx: stored[0], fy: stored[1] } : {}) };
      }
      const place = arranged.get(n.id);
      if (place) return { x: W / 2 + place[0], y: H / 2 + place[1], vx: 0, vy: 0, r, node: n };
      const radius = 18 + Math.sqrt(i + 1) * 9;
      return { x: W / 2 + radius * Math.cos(angle), y: H / 2 + radius * 0.72 * Math.sin(angle), vx: 0, vy: 0, r, node: n };
    });
    if (storedPositions.size) {
      // A new node appears beside what it is connected to.
      const placed = new Map(layout.filter((node) => storedPositions.has(node.node.id)).map((node) => [node.node.id, node]));
      for (const [index, node] of layout.entries()) {
        if (placed.has(node.node.id)) continue;
        const neighbors = [...(adjacency.get(node.node.id) || [])]
          .map((id) => placed.get(id)).filter((neighbor): neighbor is LN => Boolean(neighbor));
        if (!neighbors.length) continue;
        const angle = index * 2.399963229728653;
        node.x = neighbors.reduce((sum, neighbor) => sum + neighbor.x, 0) / neighbors.length + 24 * Math.cos(angle);
        node.y = neighbors.reduce((sum, neighbor) => sum + neighbor.y, 0) / neighbors.length + 24 * Math.sin(angle);
      }
    }
    layoutRef.current = layout;
    layoutByIdRef.current = new Map(layout.map((node) => [node.node.id, node]));
  }, [adjacency, data.nodes, data.edges, layoutMode, layoutStorageKey]);

  useEffect(() => { initLayout(); }, [initLayout]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const selection = select<HTMLCanvasElement, unknown>(canvas);
    const behavior = d3Zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([0.08, 8])
      .filter((event) => {
        if (event.type === "dblclick") return false;
        if (event.type !== "mousedown") return true;
        if (event.button !== 0) return false;
        const transform = zoomTransform(canvas);
        const rect = canvas.getBoundingClientRect();
        const [worldX, worldY] = transform.invert([event.clientX - rect.left, event.clientY - rect.top]);
        return !layoutRef.current.some(
          (node) => Math.hypot(worldX - node.x, worldY - node.y) <= node.r + 4,
        );
      })
      .on("start", (event) => {
        if (event.sourceEvent) userMovedCameraRef.current = true;
      })
      .on("zoom", (event) => {
        const rect = container.getBoundingClientRect();
        const nextZoom = event.transform.k;
        const nextPan = {
          x: event.transform.x - rect.width / 2 + nextZoom * W / 2,
          y: event.transform.y - rect.height / 2 + nextZoom * H / 2,
        };
        viewRef.current = { zoom: nextZoom, pan: nextPan };
        if (layoutRef.current.length <= LIVE_REDRAW_NODES) {
          requestDraw();
          window.clearTimeout(cameraCommitTimerRef.current);
          cameraCommitTimerRef.current = window.setTimeout(() => {
            setZoom(nextZoom);
            setPan(nextPan);
          }, 160);
          return;
        }
        const renderedView = renderedViewRef.current;
        const scale = nextZoom / renderedView.zoom;
        const offsetX = (1 - scale) * rect.width / 2 + nextPan.x - scale * renderedView.pan.x;
        const offsetY = (1 - scale) * rect.height / 2 + nextPan.y - scale * renderedView.pan.y;
        canvas.style.transformOrigin = "0 0";
        canvas.style.transform = `translate(${offsetX}px, ${offsetY}px) scale(${scale})`;
        window.clearTimeout(cameraCommitTimerRef.current);
        cameraCommitTimerRef.current = window.setTimeout(() => {
          setZoom(nextZoom);
          setPan(nextPan);
        }, 300);
      });

    zoomBehaviorRef.current = behavior;
    selection.call(behavior);
    const rect = container.getBoundingClientRect();
    const initial = zoomIdentity
      .translate(rect.width / 2 + viewRef.current.pan.x, rect.height / 2 + viewRef.current.pan.y)
      .scale(viewRef.current.zoom)
      .translate(-W / 2, -H / 2);
    selection.call(behavior.transform, initial);

    fitGraphRef.current = (duration = 520) => {
      if (!layoutRef.current.length) return;
      const bounds = layoutRef.current.reduce(
        (box, node) => {
          const x = node.targetX ?? node.x;
          const y = node.targetY ?? node.y;
          return {
            minX: Math.min(box.minX, x - node.r),
            maxX: Math.max(box.maxX, x + node.r),
            minY: Math.min(box.minY, y - node.r),
            maxY: Math.max(box.maxY, y + node.r),
          };
        },
        { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity },
      );
      const viewport = container.getBoundingClientRect();
      const graphWidth = Math.max(1, bounds.maxX - bounds.minX);
      const graphHeight = Math.max(1, bounds.maxY - bounds.minY);
      const padding = Math.min(72, Math.max(28, Math.min(viewport.width, viewport.height) * 0.07));
      const fittedScale = Math.max(
        0.08,
        Math.min(1.4, (viewport.width - padding * 2) / graphWidth, (viewport.height - padding * 2) / graphHeight),
      );
      const centerX = (bounds.minX + bounds.maxX) / 2;
      const centerY = (bounds.minY + bounds.maxY) / 2;
      const target = zoomIdentity
        .translate(viewport.width / 2, viewport.height / 2)
        .scale(fittedScale)
        .translate(-centerX, -centerY);
      selection.interrupt();
      if (duration <= 0) selection.call(behavior.transform, target);
      else selection.transition().duration(duration).call(behavior.transform, target);
    };

    const cameraDuration = (milliseconds: number) => (
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : milliseconds
    );
    if (cameraRef) {
      cameraRef.current = {
        zoomBy: (factor) => {
          userMovedCameraRef.current = true;
          selection.interrupt().transition().duration(cameraDuration(180)).call(behavior.scaleBy, factor);
        },
        fit: () => {
          userMovedCameraRef.current = false;
          fitGraphRef.current?.(cameraDuration(360));
        },
      };
    }

    return () => {
      if (cameraRef) cameraRef.current = null;
      window.clearTimeout(cameraCommitTimerRef.current);
      canvas.style.transform = "";
      selection.interrupt().on(".zoom", null);
      zoomBehaviorRef.current = null;
      fitGraphRef.current = null;
    };
  }, [cameraRef, requestDraw, setPan, setZoom]);

  useEffect(() => {
    if (cameraAnimatingRef.current) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const behavior = zoomBehaviorRef.current;
    if (!canvas || !container || !behavior) return;
    const rect = container.getBoundingClientRect();
    const desired = zoomIdentity
      .translate(rect.width / 2 + pan.x, rect.height / 2 + pan.y)
      .scale(zoom)
      .translate(-W / 2, -H / 2);
    const current = zoomTransform(canvas);
    if (
      Math.abs(current.k - desired.k) > 0.0001
      || Math.abs(current.x - desired.x) > 0.1
      || Math.abs(current.y - desired.y) > 0.1
    ) {
      select<HTMLCanvasElement, unknown>(canvas).call(behavior.transform, desired);
    }
  }, [pan, zoom]);

  useEffect(() => {
    layoutWorkerRef.current?.terminate();
    layoutWorkerRef.current = null;
    initialWorkerSettledRef.current = false;
    userMovedCameraRef.current = Boolean(selectedIdRef.current);
    if (layoutMode !== "brain" || !layoutRef.current.length) {
      setArranging(false);
      if (!userMovedCameraRef.current) fitGraphRef.current?.(0);
      requestDraw();
      return;
    }

    const nodes = layoutRef.current;
    // At this scale a force pass adds CPU cost without producing a readable
    // global layout. Keep the deterministic progressive layout interactive.
    if (nodes.length >= 8_000) {
      setArranging(false);
      const fitTimers = [window.setTimeout(() => {
        if (!userMovedCameraRef.current) fitGraphRef.current?.(0);
      }, 80)];
      setRenderRevision((value) => value + 1);
      return () => {
        fitTimers.forEach(window.clearTimeout);
      };
    }

    if (data.edgesPending) {
      // The connections are on their way: a layout without them would be redone at
      // once. Known places are shown now; otherwise the graph waits for them.
      let known = false;
      try {
        const stored = JSON.parse(sessionStorage.getItem(layoutStorageKey) || "{}") as Record<string, unknown>;
        known = nodes.filter((node) => stored[node.node.id]).length >= nodes.length * 0.9;
      } catch {
        known = false;
      }
      setArranging(!known);
      if (known && !userMovedCameraRef.current) fitGraphRef.current?.(0);
      requestDraw();
      return;
    }

    const ids = new Set(nodes.map((node) => node.node.id));
    const links: PhysicsEdge[] = data.edges
      .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
      .map((edge) => ({
        source: edge.source,
        target: edge.target,
        weight: edge.confidenceInterval?.lower ?? edge.confidence ?? 0.5,
      }));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let settled = false;
    try {
      const stored = JSON.parse(sessionStorage.getItem(layoutStorageKey) || "{}") as Record<string, unknown>;
      const known = nodes.filter((node) => stored[node.node.id]).length;
      const storedEdges = Number(sessionStorage.getItem(`${layoutStorageKey}:edges`) || 0);
      settled = links.length > 0 && known >= nodes.length * 0.9 && storedEdges >= links.length * 0.9;
    } catch {
      settled = false;
    }
    if (settled) fitGraphRef.current?.(0);
    // Without known positions the first ones are only a spiral: the graph is shown
    // when the worker has arranged it, not while it moves into place.
    setArranging(!settled);
    requestDraw();

    let worker: Worker;
    try {
      worker = new Worker(new URL("./graph-layout.worker.ts", import.meta.url), { type: "module" });
    } catch {
      setArranging(false);
      fitGraphRef.current?.(0);
      return;
    }
    layoutWorkerRef.current = worker;
    let moveFrame = 0;
    let finished = false;
    const finish = () => {
      persistLayout();
      if (initialWorkerSettledRef.current) return;
      initialWorkerSettledRef.current = true;
      if (!userMovedCameraRef.current) fitGraphRef.current?.(reduceMotion ? 0 : 360);
    };
    // The worker and the screen have their own rhythm: each frame covers part of
    // the way that is left, so the movement has no steps and no jumps.
    const move = () => {
      moveFrame = 0;
      let moving = false;
      for (const node of nodes) {
        if (node.targetX === undefined || node.targetY === undefined) continue;
        const x = node.targetX - node.x;
        const y = node.targetY - node.y;
        if (reduceMotion || Math.abs(x) + Math.abs(y) < 0.08) {
          node.x = node.targetX;
          node.y = node.targetY;
          continue;
        }
        node.x += x * 0.24;
        node.y += y * 0.24;
        moving = true;
      }
      requestDraw();
      if (moving) moveFrame = requestAnimationFrame(move);
      else if (finished) finish();
    };
    let firstUpdate = true;
    worker.onmessage = ({ data: update }: MessageEvent<LayoutUpdate>) => {
      nodes.forEach((node, index) => {
        if (node.fx != null || node.fy != null) {
          node.targetX = undefined;
          node.targetY = undefined;
          return;
        }
        node.targetX = update.positions[index * 2];
        node.targetY = update.positions[index * 2 + 1];
      });
      finished = update.done;
      if (firstUpdate) {
        firstUpdate = false;
        if (!settled) {
          // The first arranged picture is shown as it is, then refined calmly.
          for (const node of nodes) {
            if (node.targetX === undefined || node.targetY === undefined) continue;
            node.x = node.targetX;
            node.y = node.targetY;
          }
        }
        if (!userMovedCameraRef.current) fitGraphRef.current?.(settled && !reduceMotion ? 420 : 0);
        setArranging(false);
      }
      if (!moveFrame) moveFrame = requestAnimationFrame(move);
    };
    worker.onerror = () => {
      setArranging(false);
      worker.terminate();
      if (layoutWorkerRef.current === worker) layoutWorkerRef.current = null;
      if (!userMovedCameraRef.current) fitGraphRef.current?.(0);
    };
    const viewport = containerRef.current?.getBoundingClientRect();
    const physicsNodes: PhysicsNode[] = nodes.map((node) => ({
      id: node.node.id,
      x: node.x,
      y: node.y,
      fx: node.fx,
      fy: node.fy,
      r: node.r,
      group: node.node.clusterId != null ? String(node.node.clusterId) : "",
      order: `${node.node.type}:${node.node.colorId || ""}`,
    }));
    worker.postMessage({
      type: "init",
      nodes: physicsNodes,
      edges: links,
      width: W,
      height: H,
      aspect: viewport && viewport.height > 0 ? viewport.width / viewport.height : 1,
      settled,
      still: reduceMotion,
    });

    return () => {
      setArranging(false);
      worker.terminate();
      cancelAnimationFrame(moveFrame);
      if (layoutWorkerRef.current === worker) layoutWorkerRef.current = null;
    };
  }, [data.nodes, data.edges, data.edgesPending, layoutMode, layoutStorageKey, persistLayout, requestDraw]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const canvasEl = canvas;
    const ctx = canvasEl.getContext("2d")!;

    function prepareCanvas() {
      const rect = containerRef.current?.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect?.width || 1));
      const height = Math.max(1, Math.floor(rect?.height || 1));
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.floor(width * dpr);
      const pixelHeight = Math.floor(height * dpr);
      if (canvasEl.width !== pixelWidth || canvasEl.height !== pixelHeight) {
        canvasEl.width = pixelWidth;
        canvasEl.height = pixelHeight;
        canvasEl.style.width = `${width}px`;
        canvasEl.style.height = `${height}px`;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { width, height };
    }

    function render() {
      const { width, height } = prepareCanvas();
      const currentView = viewRef.current;
      const renderZoom = currentView.zoom;
      const renderPan = currentView.pan;
      canvasEl.style.transform = "";
      const ct = ctx;
      ct.clearRect(0, 0, width, height);
      ct.save();
      ct.translate(width / 2 + renderPan.x, height / 2 + renderPan.y);
      ct.scale(renderZoom, renderZoom);
      ct.translate(-W / 2, -H / 2);

      const nodes = layoutRef.current;
      const nodeIndex = layoutByIdRef.current;
      const margin = 100;
      const visibleCandidates = nodes.filter((node) => {
        const screenX = width / 2 + renderPan.x + renderZoom * (node.x - W / 2);
        const screenY = height / 2 + renderPan.y + renderZoom * (node.y - H / 2);
        return screenX >= -margin && screenX <= width + margin
          && screenY >= -margin && screenY <= height + margin;
      });
      const largeGraph = data.nodes.length >= 5_000;
      const nodeBudget = largeGraph
        ? renderZoom < 0.25 ? 80 : renderZoom < 0.65 ? 160 : 320
        : Number.POSITIVE_INFINITY;
      const sampleStride = Math.max(1, Math.ceil(visibleCandidates.length / nodeBudget));
      const visibleNodes = visibleCandidates.filter(
        (node, index) => (
          index % sampleStride === 0
          || node.node.id === selectedId
          || highlighted.has(node.node.id)
          || manualNodes.current.has(node.node.id)
        ),
      );
      const spatialIndex = new Map<string, LN[]>();
      for (const node of visibleNodes) {
        const key = `${Math.floor(node.x / 96)}:${Math.floor(node.y / 96)}`;
        const bucket = spatialIndex.get(key);
        if (bucket) bucket.push(node);
        else spatialIndex.set(key, [node]);
      }
      spatialIndexRef.current = spatialIndex;
      const visibleIds = new Set(visibleNodes.map((node) => node.node.id));

      const theme = readGraphTheme();
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const fade = focusFadeRef.current;
      if (fade.current !== focusedIds) {
        focusFadeRef.current = { previous: fade.current, current: focusedIds, startedAt: performance.now() };
      }
      const { previous, startedAt } = focusFadeRef.current;
      const fadeProgress = reducedMotion ? 1 : Math.min(1, (performance.now() - startedAt) / FOCUS_FADE_MS);
      const visibilityIn = (ids: Set<string>, id: string) => (!ids.size || ids.has(id) ? 1 : DIMMED);
      const visibilityOf = (id: string) => {
        const before = visibilityIn(previous, id);
        return before + (visibilityIn(focusedIds, id) - before) * fadeProgress;
      };

      // Edges of one colour are one path: lines that cross do not add up to a
      // dark spot, and a dense graph needs few drawing operations.
      const calm = Math.min(1, Math.max(0.5, 1.25 - Math.log10(data.edges.length + 1) / 4.2));
      const drawArrows = renderZoom >= 1.3 || Boolean(focusId);
      type Segment = { source: LN; target: LN; directed: boolean };
      const quiet = new Map<string, Segment[]>();
      const bright: Segment[] = [];
      for (const e of data.edges) {
        const source = nodeIndex.get(e.source);
        const target = nodeIndex.get(e.target);
        if (!source || !target || (!visibleIds.has(e.source) && !visibleIds.has(e.target))) continue;
        const segment = { source, target, directed: !SYMMETRIC_EDGES.has(e.type) };
        const focused = focusRoots.has(e.source) || focusRoots.has(e.target);
        if (focused || (!focusId && (highlighted.has(e.source) || highlighted.has(e.target)))) {
          bright.push(segment);
          continue;
        }
        const support = e.confidenceInterval?.lower ?? e.confidence ?? 0;
        const key = `${edgeColor(e.type)}|${support >= 0.66 ? 1.15 : support >= 0.33 ? 0.85 : 0.65}`;
        const group = quiet.get(key);
        if (group) group.push(segment);
        else quiet.set(key, [segment]);
      }
      const strokeSegments = (segments: Segment[], color: string, width: number, alpha: number, arrow: number) => {
        ct.globalAlpha = alpha;
        ct.strokeStyle = color;
        ct.lineWidth = width;
        ct.beginPath();
        for (const { source, target } of segments) {
          ct.moveTo(source.x, source.y);
          ct.lineTo(target.x, target.y);
        }
        ct.stroke();
        if (!arrow) return;
        ct.fillStyle = color;
        ct.beginPath();
        for (const { source, target, directed } of segments) {
          if (!directed) continue;
          const angle = Math.atan2(target.y - source.y, target.x - source.x);
          const tipX = target.x - Math.cos(angle) * (target.r + 3);
          const tipY = target.y - Math.sin(angle) * (target.r + 3);
          ct.moveTo(tipX, tipY);
          ct.lineTo(tipX - Math.cos(angle - Math.PI / 7) * arrow, tipY - Math.sin(angle - Math.PI / 7) * arrow);
          ct.lineTo(tipX - Math.cos(angle + Math.PI / 7) * arrow, tipY - Math.sin(angle + Math.PI / 7) * arrow);
          ct.closePath();
        }
        ct.fill();
      };
      const quietAlpha = (theme.dark ? 0.42 : 0.34) * calm
        * (focusId ? 1 - 0.65 * fadeProgress : 0.35 + 0.65 * fadeProgress);
      for (const [key, segments] of quiet) {
        const [color, width] = key.split("|");
        strokeSegments(segments, color, Number(width), quietAlpha, drawArrows && !focusId ? 3 : 0);
      }
      if (bright.length) {
        strokeSegments(bright, COLORS.selected.fill, 1.4, focusId ? 0.3 + 0.5 * fadeProgress : 0.7, 4.5);
      }
      ct.globalAlpha = 1;

      let hasActivePulse = false;
      for (const n of visibleNodes) {
        const manualInsight = manualNodes.current.get(n.node.id);
        const screenX = width / 2 + renderPan.x + renderZoom * (n.x - W / 2);
        const screenY = height / 2 + renderPan.y + renderZoom * (n.y - H / 2);
        if (manualInsight && manualInsightScope !== undefined && document.visibilityState !== "hidden"
          && screenX >= 0 && screenX <= width && screenY >= 0 && screenY <= height) {
          freshNodes.current.set(n.node.id, performance.now());
          acknowledgeManualInsight(manualInsightScope, manualInsight);
          manualNodes.current.delete(n.node.id);
        }
        const isSel = n.node.id === selectedId;
        const isHighlighted = n.node.id === hoveredId || highlighted.has(n.node.id);
        const nodeType = n.node.type as NodeColorKey;
        const semanticColor = data.palette?.[n.node.colorId || ""];
        const configuredColors = COLORS[nodeType];
        const fallbackColors = configuredColors && "label" in configuredColors
          ? configuredColors
          : COLORS.note;
        const fill = nodeType === "note" || nodeType === "insight"
          ? COLORS[nodeType].fill
          : semanticColor
            ? (theme.dark && semanticColor.darkHex) || semanticColor.lightHex
            : n.node.colorId === "pending"
              ? COLORS.orphan.fill
              : fallbackColors.fill;
        const colorPending = fill === COLORS.orphan.fill;
        const r = isSel ? n.r * 1.2 : n.r;
        const shape = nodeShape(n.node.type);
        const addedAt = freshNodes.current.get(n.node.id);
        const isNew = addedAt && (performance.now() - addedAt) < 4000;
        hasActivePulse = hasActivePulse || Boolean(isNew);
        const pulsePhase = isNew ? (performance.now() - addedAt) / 4000 : 1; // 0 → 1 over 4s

        const visibility = visibilityOf(n.node.id);
        ct.globalAlpha = visibility;
        if (isSel || isHighlighted) {
          pathNodeShape(ct, n.x, n.y, r + 6, shape);
          ct.fillStyle = isSel ? COLORS.selected.glow : "rgba(204,65,104,0.18)"; ct.fill();
        }

        if (isNew && !isSel) {
          const pulseRadius = reducedMotion ? r + 10 : r + 8 + Math.sin(pulsePhase * Math.PI * 4) * 4;
          const alpha = (1 - pulsePhase) * 0.4;
          ct.beginPath(); ct.arc(n.x, n.y, pulseRadius, 0, Math.PI * 2);
          ct.fillStyle = `rgba(217,138,0,${alpha})`;
          ct.fill();
        }

        // A gap of background colour separates the node from the lines under it.
        ct.globalAlpha = 1;
        pathNodeShape(ct, n.x, n.y, r + 1.8, shape);
        ct.fillStyle = theme.background; ct.fill();
        ct.globalAlpha = visibility;
        pathNodeShape(ct, n.x, n.y, r, shape);
        if (colorPending) {
          // Its cluster is not known yet: an outline in the colour of its kind, filled later.
          ct.fillStyle = theme.background; ct.fill();
          ct.lineWidth = Math.max(1.5, r * 0.3);
          ct.strokeStyle = fallbackColors.fill; ct.stroke();
        } else {
          ct.fillStyle = fill; ct.fill();
        }
        ct.globalAlpha = 1;
      }

      // Labels last and in screen pixels: sharp at any zoom, over every node.
      ct.restore();
      ct.save();
      ct.textAlign = "left";
      ct.textBaseline = "middle";
      ct.lineJoin = "round";
      const priority = (node: LN) => (
        node.node.id === selectedId ? 4_000
          : highlighted.has(node.node.id) ? 3_000
            : focusedIds.has(node.node.id) ? 2_000 : 0
      ) + node.r;
      const focusing = focusedIds.size > 0;
      const labelBudget = focusing ? 40 : showFilteredLabels ? 80 : Math.round(Math.min(90, 8 + 18 * renderZoom * renderZoom));
      const onScreen = visibleNodes
        .filter((node) => !focusing || focusedIds.has(node.node.id))
        .map((node) => ({
          node,
          x: width / 2 + renderPan.x + renderZoom * (node.x - W / 2),
          y: height / 2 + renderPan.y + renderZoom * (node.y - H / 2),
          r: node.r * renderZoom,
        }));
      const taken: LabelBox[] = [];
      let written = 0;
      for (const item of [...onScreen].sort((a, b) => priority(b.node) - priority(a.node))) {
        if (written >= labelBudget) break;
        const n = item.node;
        const id = n.node.id;
        // The card of the hovered node already shows its name.
        if (id === hoveredId && id !== selectedId) continue;
        const emphasized = id === selectedId || highlighted.has(id);
        if (!emphasized && !focusing && !showFilteredLabels && n.r * renderZoom < 6.5) continue;
        const label = shortened(shortNodeLabel(n.node.label || n.node.title || ""), renderZoom < 1 && !emphasized ? 26 : 44);
        if (!label) continue;
        ct.globalAlpha = focusing ? fadeProgress : 1;
        const done = drawNodeLabel(
          ct, label, item.x, item.y, item.r, taken,
          (box) => onScreen.some((other) => (
            other !== item
            && other.x + other.r > box.left && other.x - other.r < box.right
            && other.y + other.r > box.top && other.y - other.r < box.bottom
          )),
          theme, { strong: emphasized, required: id === selectedId },
        );
        if (done) written += 1;
      }
      if (fadeProgress < 1) hasActivePulse = true;

      ct.globalAlpha = 1;
      ct.restore();
      renderedViewRef.current = currentView;
      if (hasActivePulse) requestDraw();
    }
    drawRef.current = render;
    render();
  }, [data, zoom, pan, selectedId, hoveredId, focusId, focusRoots, focusedIds, highlighted, renderRevision, requestDraw, showFilteredLabels, manualInsightScope]);

  const toWorld = (cx: number, cy: number) => {
    if (!containerRef.current) return { x: 0, y: 0 };
    const r = containerRef.current.getBoundingClientRect();
    const currentView = viewRef.current;
    return {
      x: (cx - r.left - r.width / 2 - currentView.pan.x) / currentView.zoom + W / 2,
      y: (cy - r.top - r.height / 2 - currentView.pan.y) / currentView.zoom + H / 2,
    };
  };

  const findNodeAt = (cx: number, cy: number) => {
    const world = toWorld(cx, cy);
    const cellX = Math.floor(world.x / 96);
    const cellY = Math.floor(world.y / 96);
    for (let x = cellX - 1; x <= cellX + 1; x += 1) {
      for (let y = cellY - 1; y <= cellY + 1; y += 1) {
        const candidates = spatialIndexRef.current.get(`${x}:${y}`) || [];
        const hit = candidates.find(
          (node) => Math.hypot(world.x - node.x, world.y - node.y) < Math.max(node.r, 12 / Math.max(viewRef.current.zoom, 0.08)),
        );
        if (hit) return hit;
      }
    }
    return undefined;
  };

  const releaseDrag = () => {
    const drag = dragRef.current;
    const node = drag.nodeIdx >= 0 ? layoutRef.current[drag.nodeIdx] : undefined;
    const moved = drag.moved;
    if (moved) suppressClickUntilRef.current = performance.now() + 300;
    drag.active = false;
    drag.moved = false;
    drag.nodeIdx = -1;
    if (!node || !moved) return;
    node.fx = node.x;
    node.fy = node.y;
    node.vx = 0;
    node.vy = 0;
    if (moved) layoutWorkerRef.current?.postMessage({ type: "release", id: node.node.id });
    persistLayout();
  };

  return (
    <div ref={containerRef} className="relative h-full w-full cursor-grab overflow-hidden bg-background">
      {arranging && (
        <div className="bb-graph-arranging" role="status">
          <AgentSprite agent="cartographer" state="working" />
          <span>Arranging the graph…</span>
        </div>
      )}
      <canvas
        ref={canvasRef}
        className={`absolute transition-opacity duration-300 ${arranging ? "opacity-0" : "opacity-100"}`}
        role="img"
        aria-label={`Knowledge graph with ${data.nodes.length} nodes and ${data.edges.length} connections`}
        data-layout-engine="d3-force-v7-worker"
        data-velocity-decay={VELOCITY_DECAY}
        data-collision-padding={COLLISION_PADDING}
        data-node-radius-range="4-11"
        data-node-border="none"
        data-edge-policy="all-visible"
        data-drag-physics="linked-neighbors"
        data-node-label-policy="no-overlap"
        data-drag-open-threshold="5"
        data-selected-node={selectedId || ""}
        onMouseDown={e => {
          const candidate = findNodeAt(e.clientX, e.clientY);
          const hit = candidate ? layoutRef.current.indexOf(candidate) : -1;
          if (hit < 0) return;
          // A node drag is a manual camera interaction too. Stop any in-flight
          // auto-fit and prevent a late worker result from reframing the graph.
          userMovedCameraRef.current = true;
          if (canvasRef.current) select(canvasRef.current).interrupt();
          dragRef.current = { active: true, moved: false, startX: e.clientX, startY: e.clientY, nodeIdx: hit, vx: 0, vy: 0, lastT: performance.now() };
        }}
        onMouseMove={e => {
          if (dragRef.current.active) {
            if (!dragRef.current.moved) {
              dragRef.current.moved = Math.hypot(
                e.clientX - dragRef.current.startX,
                e.clientY - dragRef.current.startY,
              ) >= 5;
              if (!dragRef.current.moved) return;
              setTooltip(null);
              setHoveredId(null);
            }
            if (dragRef.current.nodeIdx >= 0) {
              const n = layoutRef.current[dragRef.current.nodeIdx];
              const w = toWorld(e.clientX, e.clientY);
              const now = performance.now();
              const elapsed = Math.max(1, now - dragRef.current.lastT);
              dragRef.current.vx = (w.x - n.x) / elapsed;
              dragRef.current.vy = (w.y - n.y) / elapsed;
              dragRef.current.lastT = now;
              n.fx = w.x;
              n.fy = w.y;
              n.x = w.x;
              n.y = w.y;
              layoutWorkerRef.current?.postMessage({ type: "drag", id: n.node.id, x: w.x, y: w.y });
              requestDraw();
            }
            return;
          }
          const hit = findNodeAt(e.clientX, e.clientY);
          if (hit) {
            setHoveredId(hit.node.id);
            const info = tctx.current.get(hit.node.id);
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect) return;
            const currentView = viewRef.current;
            const nodeX = rect.width / 2 + currentView.pan.x + currentView.zoom * (hit.x - W / 2);
            const nodeY = rect.height / 2 + currentView.pan.y + currentView.zoom * (hit.y - H / 2);
            const cardWidth = 320;
            const gap = Math.max(10, hit.r * currentView.zoom + 10);
            const x = nodeX + gap + cardWidth <= rect.width - 8
              ? nodeX + gap
              : Math.max(8, nodeX - gap - cardWidth);
            const y = Math.max(8, Math.min(rect.height - 250, nodeY - 72));
            setTooltip({ x, y, n: { ...hit.node, degree: info?.degree, edgeTypes: info?.edgeTypes, relations: info?.relations } });
          } else {
            setHoveredId(null);
            setTooltip(null);
          }
        }}
        onMouseLeave={() => {
          if (dragRef.current.active) releaseDrag();
          setHoveredId(null);
          setTooltip(null);
        }}
        onMouseUp={releaseDrag}
        onDoubleClick={e => {
          const hit = findNodeAt(e.clientX, e.clientY);
          if (hit?.node.path && onNavigate) { onSelect?.(null); onNavigate(hit.node.path); }
        }}
        onClick={e => {
          if (dragRef.current.active || performance.now() < suppressClickUntilRef.current) return;
          const hit = findNodeAt(e.clientX, e.clientY);
          pendingOpenNodeRef.current = hit || null;
          onSelect?.(hit ? hit.node.id : null);
        }}
      />

      {tooltip && (
        <div role="tooltip" className="pointer-events-none absolute z-30 w-80 rounded-md border border-white/10 bg-[#1D1B18]/95 px-3 py-3 text-2xs text-white backdrop-blur"
          style={{ left: tooltip.x, top: tooltip.y }}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 break-words text-xs font-semibold leading-4">{tooltip.n.label}</div>
            <span className="shrink-0 text-2xs font-semibold opacity-65">{tooltip.n.type}</span>
          </div>
          <div className="mt-2 line-clamp-4 text-2xs leading-4 opacity-85">
            {tooltip.n.summary || tooltip.n.title || tooltip.n.source || "Summary not generated yet."}
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-white/10 pt-2 text-2xs">
            <div><dt className="opacity-55">Connections</dt><dd className="font-medium opacity-90">{tooltip.n.degree ?? 0}</dd></div>
            {["concept", "entity", "topic", "context", "insight", "gap", "study_path"].includes(tooltip.n.type) && tooltip.n.confidenceInterval?.method !== "not_applicable" && <div><dt className="opacity-55">Evidence support</dt><dd className="font-medium opacity-90">{formatTooltipConfidence(tooltip.n.confidenceInterval?.score ?? tooltip.n.confidence, tooltip.n.confidenceInterval?.method)}</dd></div>}
            <div><dt className="opacity-55">Semantic state</dt><dd className="truncate font-medium opacity-90">{tooltip.n.semanticState || "pending"}</dd></div>
            <div><dt className="opacity-55">Context cluster</dt><dd className="truncate font-medium opacity-90">{tooltip.n.clusterId != null ? `Cluster ${tooltip.n.clusterId}` : "Pending"}</dd></div>
          </dl>
          {tooltip.n.relations?.length > 0 && (
            <div className="mt-2 border-t border-white/10 pt-2">
              <div className="mb-1 text-2xs font-semibold opacity-55">Key relationships</div>
              <div className="space-y-1">
                {tooltip.n.relations.slice(0, 3).map((relation: any, index: number) => (
                  <div key={`${relation.direction}-${relation.type}-${relation.peer}-${index}`} className="flex min-w-0 items-center gap-1.5 text-2xs leading-3 opacity-85">
                    {relation.direction === "out"
                      ? <ArrowRight className="size-2.5 shrink-0 opacity-70" aria-label="to" />
                      : <ArrowLeft className="size-2.5 shrink-0 opacity-70" aria-label="from" />}
                    <span className="shrink-0 font-medium">{humanEdgeType(relation.type)}</span>
                    <span className="truncate opacity-70">{relation.peer}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {tooltip.n.path && (
            <div className="mt-2 truncate border-t border-white/10 pt-2 text-2xs opacity-55">{tooltip.n.path}</div>
          )}
          {(tooltip.n.createdBy || tooltip.n.createdByModel) && (
            <div className="mt-1 text-2xs opacity-45">Created by {tooltip.n.createdBy || "system"}{tooltip.n.createdByModel ? ` using ${tooltip.n.createdByModel}` : ""}</div>
          )}
        </div>
      )}
    </div>
  );
}
