"use client";

import { queueManualInsight } from "@/lib/manual-insight-highlight";
import { readResource } from "@/lib/read-resource";
import { pollResource } from "@/lib/poll-resource";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Route } from "next";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GraphCanvas, useGraphData, type GraphCamera, type GraphLayoutMode } from "./graph-view";
import { formatEvidenceLabel } from "./graph-formatters";
import { askNoteHref, askReferenceHref, type AskReference } from "./ask-references";
import { AskNotePlan } from "./ask-note-plan";
import { AskEditorDiffPlan, type EditorDiffTarget } from "./ask-editor-diff-plan";
import { AskDraftRecovery } from "./ask-draft-recovery";
import { AskFailedRecovery } from "./ask-failed-recovery";
import { t } from "@/i18n";
import { apiFetch, appPath } from "@/contexts/workspace-context";
import { diagnosticMessages, isFilterHidden, type PipelineDiagnostic } from "@/lib/diagnostics";
import { VoicePromptButton } from "./voice-prompt-button";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  BrainCircuit,
  ChevronDown,
  Filter,
  Focus,
  Home,
  LayoutDashboard,
  Lightbulb,
  List,
  Maximize2,
  MessageSquareText,
  Minus,
  Network,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  CornerDownRight,
  MessagesSquare,
} from "lucide-react";
import { AgentsAtWork } from "./agents/agents-at-work";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { movementIsOff } from "@/lib/performance-mode";

const loadAskMarkdown = () => import("./ask-markdown").then((module) => module.AskMarkdown);
const AskMarkdown = dynamic(loadAskMarkdown, {
  loading: () => <p className="text-sm text-muted">Loading answer…</p>,
});

const EDGE_COLORS: Record<string, string> = {
  references: "#3C8F5A",
  derived_from: "#4F7CCB",
  mentions: "#96B55C",
  about: "#D98A00",
  supports: "#4A8F6A",
  contradicts: "#B85C4A",
  contrasts_with: "#8B6F9F",
  same_as: "#B85C4A",
  example_of: "#4A8F6A",
  applies_to: "#9F6B4A",
  prerequisite_for: "#3C8F5A",
  broader: "#557A95",
  narrower: "#557A95",
  instance_of: "#2E9D68",
  part_of: "#6B4A2D",
  attached_to: "#7A6F64",
  contextualizes: "#D98A00",
  related: "#6B4A2D",
  default: "#B89B82",
};

const NODE_LEGEND = [
  ["vault", "■", "Vault namespace"],
  ["note", "●", "Note root · Berry red"],
  ["concept", "◆", "Concept"],
  ["entity", "⬡", "Entity"],
  ["topic", "▲", "Topic"],
  ["context", "▼", "Context"],
  ["insight", "▭", "Insight highlight"],
  ["source", "▰", "Source"],
  ["attachment", "◫", "Attachment"],
  ["gap", "◇", "Knowledge gap"],
  ["study_path", "›", "Study path"],
  ["cluster", "▤", "Computed cluster"],
] as const;

const EDGE_ROLES: Record<string, string> = {
  mentions: "Note identifies knowledge",
  about: "Work has a primary subject",
  references: "Document cites evidence",
  derived_from: "Claim has provenance",
  supports: "Evidence supports knowledge",
  contradicts: "Evidence challenges knowledge",
  broader: "More general concept",
  narrower: "More specific concept",
  instance_of: "Entity instantiates concept",
  part_of: "Knowledge is a component",
  prerequisite_for: "Required before target",
  example_of: "Concrete example of target",
  applies_to: "Knowledge applies to target",
  same_as: "Equivalent identity",
  contrasts_with: "Symmetric contrast",
  attached_to: "Attachment belongs to note",
  contextualizes: "Source adds context",
  related: "Symmetric semantic relation",
};

function edgeColor(type: string): string {
  if (EDGE_COLORS[type]) return EDGE_COLORS[type];
  let hash = 2166136261;
  for (const character of type || "connection") {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `hsl(${Math.abs(hash) % 360} 48% 46%)`;
}

function GraphFilter({ label, value, onChange, options }: { label: string; value: string; onChange: (value: string) => void; options: Array<readonly [string, string]> }) {
  return (
    <label className="grid gap-1 text-2xs font-medium text-muted">
      {label}
      <select className="bb-field h-9 text-xs" value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}
      </select>
    </label>
  );
}

function ToolbarAction({ icon, title, description, onClick, disabled = false }: { icon: ReactNode; title: string; description: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" role="menuitem" className="flex w-full gap-3 rounded-md px-3 py-2 text-left hover:bg-surface disabled:cursor-not-allowed disabled:opacity-45" onClick={onClick} disabled={disabled}>
      <span className="mt-0.5 text-accent">{icon}</span>
      <span><span className="block text-xs font-semibold text-foreground">{title}</span><span className="mt-0.5 block text-2xs leading-4 text-muted">{description}</span></span>
    </button>
  );
}

type GraphNode = {
  id: string;
  recordId?: number;
  type: string;
  label: string;
  title?: string;
  summary?: string;
  path?: string;
  folder?: string;
  source?: string;
  status?: string;
  sourceId?: number;
  confidence?: number;
  createdBy?: string;
  createdByModel?: string;
  aiContext?: string;
  aiSummary?: string;
  sourceEvidence?: string;
  learningValue?: string;
  sourceQuality?: string;
  validationStatus?: string;
  provider?: string;
  model?: string;
  semanticState?: string;
  semanticProfileVersion?: number;
  clusterId?: number | null;
  colorId?: string;
  colorConfidence?: number;
  colorReason?: string;
};

type GraphEdge = {
  id?: number;
  source: string;
  target: string;
  type: string;
  label?: string;
  confidence?: number;
  reason?: string;
  evidence?: string[];
  status?: string;
  provider?: string;
  model?: string;
};

type GraphMutationStatus = {
  operation: "node_deleted";
  message: string;
  jobIds: number[];
  phase: "working" | "completed" | "failed";
  impact?: { invalidatedInsights?: number; incidentEdgeCount?: number };
};

type InferenceResult = {
  inferenceId?: number;
  status: "answered" | "success" | "sufficient_evidence" | "insufficient_evidence" | string;
  question: string;
  answer: string;
  relatedNodes?: Array<string | { id?: number | string; title?: string; label?: string; type?: string; path?: string }>;
  connections?: { id?: number; type: string; reason: string; confidence?: number }[];
  evidence?: Array<string | { source?: string; title?: string; text?: string; reference?: string; data?: unknown; metadata?: Record<string, unknown> }>;
  references?: AskReference[];
  actions?: string[];
  provider?: string;
  model?: string;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  activeSkills?: Array<{ id: string; name: string; category?: string }>;
};

type FlowTurn = {
  id: number;
  role: "user" | "assistant";
  content: string;
  evidenceIds: string[];
  references?: AskReference[];
  provider?: string;
  model?: string;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  status: string;
};

type AskSuggestion = {
  id: string;
  prompt: string;
  topic: string;
  source: string;
  nodeIds: number[];
};

type AskSuggestionPayload = {
  questions: AskSuggestion[];
  topics: string[];
  graph: { nodes: number; edges: number; suggestedInsights?: number; gaps?: number };
  generation?: "live_ai" | "live_ai_augmented" | "cached_ai" | "graph_context" | "unavailable";
};

type ResearchRun = {
  id: number;
  status: string;
  progress: number;
  plannedQueries: number;
  completedQueries: number;
  error?: string;
};

function resolveRelatedInferenceNodes(
  inference: InferenceResult | null,
  graphData: { nodes: GraphNode[]; edges: GraphEdge[]; stats?: any } | null,
): Array<{ id: string; label: string }> {
  if (!inference?.relatedNodes?.length || !graphData) return [];
  const resolved = new Map<string, { id: string; label: string }>();
  for (const item of inference.relatedNodes) {
    const objectId = typeof item === "object" ? item.id : undefined;
    const objectType = typeof item === "object" ? item.type : undefined;
    const found = graphData.nodes.find((node) => {
      if (typeof item === "string") return node.id === item;
      return objectId != null && node.recordId === Number(objectId)
        && (!objectType || node.type === objectType);
    });
    if (found) resolved.set(found.id, { id: found.id, label: found.label });
  }
  return [...resolved.values()];
}

function formatInferenceEvidence(
  item: NonNullable<InferenceResult["evidence"]>[number],
): string {
  return formatEvidenceLabel(item);
}

/** Four suggestions that ask different things: the same template twice says nothing new. */
function variedSuggestions(questions: AskSuggestion[], count: number): AskSuggestion[] {
  const shape = (prompt: string) => prompt.toLowerCase().replace(/["“”'][^"“”']*["“”']/g, "").split(/\s+/).slice(0, 4).join(" ");
  const chosen: AskSuggestion[] = [];
  const shapes = new Set<string>();
  const topics = new Set<string>();
  for (const pass of [0, 1, 2]) {
    for (const item of questions) {
      if (chosen.length >= count || chosen.includes(item)) continue;
      if (pass < 2 && shapes.has(shape(item.prompt))) continue;
      if (pass < 1 && topics.has(item.topic)) continue;
      chosen.push(item);
      shapes.add(shape(item.prompt));
      topics.add(item.topic);
    }
  }
  return chosen;
}

function BerryAvatar() {
  return <span className="bb-berry-avatar" aria-hidden="true" />;
}

const THINKING_STEPS = ["Reading your graph", "Choosing the evidence", "Writing the answer"];

/** While the model writes: the researcher at work, and what it does. */
function AskThinking() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (movementIsOff()) return;
    const timer = window.setInterval(() => setStep((value) => Math.min(THINKING_STEPS.length - 1, value + 1)), 2_600);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="bb-ask-thinking" role="status" aria-live="polite">
      <AgentSprite agent="researcher" state="working" />
      <div>
        <p className="text-sm font-semibold text-foreground">Grounding answer in your graph...</p>
        <ol className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {THINKING_STEPS.map((label, index) => (
            <li key={label} className={`flex items-center gap-1.5 ${index === step ? "font-medium text-foreground" : index < step ? "" : "opacity-50"}`}>
              <span className={`bb-dot ${index === step ? "bb-dot--live" : ""}`} style={{ color: index <= step ? "var(--color-success)" : undefined }} aria-hidden="true" />{label}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function AskReferenceList({ references }: { references?: AskReference[] }) {
  if (!references?.length) return null;
  return <div className="bb-ask-refs mt-4 flex flex-wrap gap-2" aria-label="Verified BerryBrain references">
    {references.map((reference) => {
      const href = askReferenceHref(reference);
      if (!href) return null;
      const kind = reference.kind === "note"
        ? "Note"
        : reference.kind === "attachment"
          ? "Attachment"
          : reference.kind === "vault"
            ? "Vault"
            : `Graph ${reference.nodeType || "node"}`;
      return <div key={`${reference.kind}:${reference.stableId}`} className="flex max-w-full flex-wrap gap-2">
        <a href={href} className="bb-action inline-flex max-w-full items-center gap-1.5 px-3 py-1.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" aria-label={`Open ${kind}: ${reference.title}${reference.vaultName && reference.kind !== "vault" ? ` (${reference.vaultName})` : ""}`}>
          <span className="shrink-0 font-semibold text-accent">{kind}</span><span className="truncate">{reference.title}</span>{reference.vaultName && reference.kind !== "vault" && <span className="shrink-0 text-muted">· {reference.vaultName}</span>}{!reference.current && <span className="shrink-0 text-muted">changed</span>}
        </a>
        {reference.kind === "graph_node" && reference.id != null && (
          <a href={appPath(`/brain?graph=open&focusNode=${encodeURIComponent(String(reference.id))}`)} className="bb-action inline-flex max-w-full items-center gap-1.5 px-3 py-1.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" aria-label={`Focus in Graph: ${reference.title}`}>
            <span className="shrink-0 font-semibold text-accent">Focus in Graph</span><span className="truncate">{reference.title}</span>
          </a>
        )}
        {reference.kind === "graph_node" && reference.sourceNotes?.map((note) => <a key={note.id} href={askNoteHref(note.path)} className="bb-action inline-flex max-w-full items-center gap-1.5 px-3 py-1.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" aria-label={`Open source note: ${note.title}${note.vaultName ? ` (${note.vaultName})` : ""}`}>
          <span className="shrink-0 font-semibold text-accent">Source note</span><span className="truncate">{note.title}</span>{note.vaultName && <span className="shrink-0 text-muted">· {note.vaultName}</span>}
        </a>)}
      </div>;
    })}
  </div>;
}

function graphNodeRecordId(node: GraphNode | undefined): number | null {
  if (node?.recordId && Number.isSafeInteger(node.recordId)) return node.recordId;
  const match = node?.id.match(/_(\d+)$/);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function GraphListView({
  data,
  selectedId,
  onOpen,
}: {
  data: { nodes: GraphNode[]; edges: GraphEdge[] };
  selectedId: string | null;
  onOpen: (id: string) => void;
}) {
  const nodeById = new Map(data.nodes.map((node) => [node.id, node]));
  const degree = new Map(data.nodes.map((node) => [node.id, 0]));
  for (const edge of data.edges) {
    degree.set(edge.source, (degree.get(edge.source) || 0) + 1);
    degree.set(edge.target, (degree.get(edge.target) || 0) + 1);
  }
  const nodes = [...data.nodes].sort((left, right) =>
    `${left.type}:${left.label}`.localeCompare(`${right.type}:${right.label}`),
  );

  return (
    <div className="h-full overflow-y-auto bg-background px-4 py-4" aria-label="Knowledge graph list view">
      <div className="mx-auto grid max-w-6xl gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="graph-list-nodes">
          <h2 id="graph-list-nodes" className="mb-2 text-xs font-semibold text-muted">Nodes</h2>
          <div className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60 bg-panel" role="list">
            {nodes.map((node) => {
              const recordId = graphNodeRecordId(node);
              return (
              <Link
                key={node.id}
                href={(recordId ? appPath(`/graph/nodes/${recordId}`) : "#") as Route}
                role="listitem"
                aria-label={node.label}
                aria-current={selectedId === node.id ? "true" : undefined}
                className={`flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface ${selectedId === node.id ? "bg-surface" : ""}`}
                onClick={(event) => {
                  event.preventDefault();
                  if (recordId) onOpen(node.id);
                }}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-foreground">{node.label}</span>
                  <span className="block text-2xs text-muted">{node.type} · {node.status || "suggested"}</span>
                </span>
                <span className="text-xs tabular-nums text-muted" aria-label={`${degree.get(node.id) || 0} connections`}>
                  {degree.get(node.id) || 0}
                </span>
              </Link>
              );
            })}
          </div>
        </section>
        <section aria-labelledby="graph-list-connections">
          <h2 id="graph-list-connections" className="mb-2 text-xs font-semibold text-muted">Connections</h2>
          <div className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/60 bg-panel" role="list">
            {data.edges.map((edge, index) => {
              const source = nodeById.get(edge.source);
              const target = nodeById.get(edge.target);
              const sourceRecordId = graphNodeRecordId(source);
              return (
                <Link
                  key={edge.id || `${edge.source}:${edge.target}:${edge.type}:${index}`}
                  href={(sourceRecordId ? appPath(`/graph/nodes/${sourceRecordId}`) : "#") as Route}
                  role="listitem"
                  className="block w-full px-3 py-2.5 text-left hover:bg-surface"
                  onClick={(event) => {
                    event.preventDefault();
                    if (sourceRecordId) onOpen(edge.source);
                  }}
                >
                  <span className="block text-sm text-foreground">{source?.label || edge.source} → {target?.label || edge.target}</span>
                  <span className="block text-2xs text-muted">{edge.type} · {edge.status || "suggested"} · {typeof edge.confidence === "number" ? `${Math.round(edge.confidence * 100)}%` : "Not evaluated"}</span>
                  {edge.reason && <span className="mt-1 block text-xs text-muted">{edge.reason}</span>}
                </Link>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}

export function GraphScreen({
  apiUrl,
  autoFocusAsk = false,
  initialAskQuery = "",
  autoSubmitAsk = false,
  askOnly = false,
  focusNodeId = "",
  onFocusNodeConsumed,
  editorTarget,
  onAskFocused,
  onClose,
  onNavigate,
  onOpenGraph,
  onOpenHome,
  onOpenSettings,
}: {
  apiUrl: string;
  autoFocusAsk?: boolean;
  initialAskQuery?: string;
  autoSubmitAsk?: boolean;
  askOnly?: boolean;
  focusNodeId?: string;
  onFocusNodeConsumed?: () => void;
  editorTarget?: EditorDiffTarget;
  onAskFocused?: () => void;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onOpenGraph?: () => void;
  onOpenHome?: () => void;
  onOpenSettings?: () => void;
}) {
  const router = useRouter();
  const { data, error, reload } = useGraphData(apiUrl, !askOnly);
  const [zoom, setZoom] = useState(1);
  const graphCameraRef = useRef<GraphCamera | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showLegend, setShowLegend] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [showGraphActions, setShowGraphActions] = useState(false);
  const [viewMode, setViewMode] = useState<"visual" | "list">(() => {
    if (typeof window === "undefined") return "visual";
    return localStorage.getItem("bb_graph_view_mode") === "list" ? "list" : "visual";
  });
  const [query, setQuery] = useState("");
  // The question being answered: shown in the conversation while the box is free again.
  const [pendingQuestion, setPendingQuestion] = useState("");
  const askInputRef = useRef<HTMLInputElement>(null);
  const flowStartingRef = useRef(false);
  const flowExitingRef = useRef(false);
  const inferenceRunningRef = useRef(false);
  const inferenceRequestIdRef = useRef(0);
  const autoSubmittedQueryRef = useRef("");
  const [filterType, setFilterType] = useState("brain_view");
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterProvider, setFilterProvider] = useState("all");
  const [filterConfidence, setFilterConfidence] = useState(0);
  const [pipelineDiag, setPipelineDiag] = useState<{ code: string; text: string }[]>([]);
  const [graphPipeline, setGraphPipeline] = useState<{ active: number; degraded: number; estimatedRemainingSeconds: number | null; estimatedRemainingSecondsP95: number | null }>({ active: 0, degraded: 0, estimatedRemainingSeconds: null, estimatedRemainingSecondsP95: null });
  const [graphMutationStatus, setGraphMutationStatus] = useState<GraphMutationStatus | null>(null);
  useEffect(() => {
    if (askOnly || apiUrl === "__demo__" || typeof window === "undefined") return;
    const raw = sessionStorage.getItem("bb_graph_mutation_status");
    if (!raw) return;
    let saved: Omit<GraphMutationStatus, "phase">;
    try {
      saved = JSON.parse(raw) as Omit<GraphMutationStatus, "phase">;
    } catch {
      sessionStorage.removeItem("bb_graph_mutation_status");
      return;
    }
    if (!Array.isArray(saved.jobIds) || !saved.jobIds.length) return;
    let cancelled = false;
    let finished = false;
    setGraphMutationStatus({ ...saved, phase: "working" });
    const refreshStatus = async () => {
      try {
        const response = await apiFetch(`${apiUrl}/api/v1/jobs?limit=200`);
        if (!response.ok) return;
        const payload = await response.json();
        const tracked = (payload.jobs || []).filter((job: { id?: number }) => saved.jobIds.includes(Number(job.id)));
        const failed = tracked.some((job: { status?: string }) => ["failed", "dead_letter"].includes(job.status || ""));
        const complete = tracked.length === saved.jobIds.length && tracked.every((job: { status?: string }) => ["completed", "superseded"].includes(job.status || ""));
        if (cancelled || (!failed && !complete)) return;
        finished = true;
        sessionStorage.removeItem("bb_graph_mutation_status");
        setGraphMutationStatus({
          ...saved,
          phase: failed ? "failed" : "completed",
          message: failed
            ? "The node was deleted, but part of the affected-subgraph recalculation needs attention."
            : "Node deletion and affected-subgraph recalculation completed.",
        });
        if (complete) void reload();
      } catch {
        // Keep the visible working state while the job endpoint is temporarily unavailable.
      }
    };
    void refreshStatus();
    const interval = window.setInterval(() => {
      if (!finished) void refreshStatus();
    }, 3000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [apiUrl, askOnly, reload]);
  useEffect(() => {
    if (!autoFocusAsk) return;
    const initialQuery = initialAskQuery.trim();
    if (initialQuery) setQuery(initialQuery);
    askInputRef.current?.focus();
    onAskFocused?.();
  }, [autoFocusAsk, initialAskQuery, onAskFocused]);
  useEffect(() => {
    const initialQuery = initialAskQuery.trim();
    if (!autoSubmitAsk || !initialQuery || query !== initialQuery) return;
    if (autoSubmittedQueryRef.current === initialQuery) return;
    autoSubmittedQueryRef.current = initialQuery;
    const frame = requestAnimationFrame(() => askInputRef.current?.form?.requestSubmit());
    return () => cancelAnimationFrame(frame);
  }, [autoSubmitAsk, initialAskQuery, query]);
  useEffect(() => {
    // Check data before graphData is declared (line 391) - use data directly
    const d = data as { nodes: GraphNode[] } | null | undefined;
    if (apiUrl === "__demo__" || !d || d.nodes.length > 0) return;
    let cancelled = false;
    apiFetch(`${apiUrl}/api/v1/vault/debug/vault-graph-pipeline`)
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => {
        if (cancelled || !p) return;
        const msgs = diagnosticMessages(p as PipelineDiagnostic);
        if (!cancelled) setPipelineDiag(msgs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [apiUrl, data]);
  useEffect(() => {
    if (askOnly || apiUrl === "__demo__") return;
    return pollResource<{ notes: { state?: string; graphState?: string; estimatedRemainingSeconds?: number | null; estimatedRemainingSecondsP95?: number | null }[] }>(
      `${apiUrl}/api/v1/jobs/pipeline-progress`,
      (payload) => {
          const notes = Array.isArray(payload.notes) ? payload.notes : [];
          const active = notes.filter((item: { state?: string }) => ["waiting", "processing"].includes(item.state || "")).length;
          const degraded = notes.filter((item: { graphState?: string }) => item.graphState === "degraded").length;
          const estimates = notes.map((item: { estimatedRemainingSeconds?: number | null }) => item.estimatedRemainingSeconds).filter((value: unknown): value is number => typeof value === "number");
          const upperEstimates = notes.map((item: { estimatedRemainingSecondsP95?: number | null }) => item.estimatedRemainingSecondsP95).filter((value: unknown): value is number => typeof value === "number");
          setGraphPipeline({ active, degraded, estimatedRemainingSeconds: estimates.length ? Math.max(...estimates) : null, estimatedRemainingSecondsP95: upperEstimates.length ? Math.max(...upperEstimates) : null });
      },
    );
  }, [apiUrl, askOnly]);
  const [showInsightNodes, setShowInsightNodes] = useState(() => {
    if (typeof window === "undefined") return true;
    return localStorage.getItem("bb_graph_show_insight_nodes") !== "0";
  });
  const showCognitiveNodes = true;
  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>(() => {
    if (typeof window === "undefined") return "brain";
    const firstOpenThisSession = sessionStorage.getItem("bb_graph_opened_this_session") !== "1";
    if (firstOpenThisSession) {
      sessionStorage.setItem("bb_graph_opened_this_session", "1");
      return "brain";
    }
    const saved = localStorage.getItem("bb_graph_layout");
    if (saved === "default") return "brain";
    return ["brain", "radial", "type", "connections"].includes(saved || "")
      ? saved as GraphLayoutMode
      : "brain";
  });
  useEffect(() => {
    const raw = sessionStorage.getItem("bb_graph_return_state");
    if (!raw) return;
    try {
      const saved = JSON.parse(raw) as {
        zoom?: number;
        pan?: { x: number; y: number };
        filterType?: string;
        filterStatus?: string;
        filterProvider?: string;
        filterConfidence?: number;
        layoutMode?: GraphLayoutMode;
        viewMode?: "visual" | "list";
      };
      if (typeof saved.zoom === "number") setZoom(saved.zoom);
      if (saved.pan) setPan(saved.pan);
      if (saved.filterType) setFilterType(saved.filterType);
      if (saved.filterStatus) setFilterStatus(saved.filterStatus);
      if (saved.filterProvider) setFilterProvider(saved.filterProvider);
      if (typeof saved.filterConfidence === "number") setFilterConfidence(saved.filterConfidence);
      if (saved.layoutMode) setLayoutMode(saved.layoutMode);
      if (saved.viewMode) setViewMode(saved.viewMode);
      sessionStorage.removeItem("bb_graph_return_state");
    } catch {
      sessionStorage.removeItem("bb_graph_return_state");
    }
  }, []);
  const [inference, setInference] = useState<InferenceResult | null>(null);
  const [inferLoading, setInferLoading] = useState(false);
  const [inferenceSaveStatus, setInferenceSaveStatus] = useState("");
  const [inferenceSaving, setInferenceSaving] = useState(false);
  const [researchModeEnabled, setResearchModeEnabled] = useState(false);
  const [researchRun, setResearchRun] = useState<ResearchRun | null>(null);
  const [researchStatus, setResearchStatus] = useState("");
  const [flowSessionId, setFlowSessionId] = useState<string | null>(null);
  const [flowTurns, setFlowTurns] = useState<FlowTurn[]>([]);
  const [flowActive, setFlowActive] = useState(false);
  const [askSuggestions, setAskSuggestions] = useState<AskSuggestionPayload | null>(null);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const [askFeedback, setAskFeedback] = useState<"" | "upvoted" | "downvoted" | "error">("");
  const [targetFocusNode, setTargetFocusNode] = useState<string>(() => {
    if (focusNodeId) return focusNodeId;
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("focusNode")?.trim() || "";
  });
  const [fetchedFocusedNode, setFetchedFocusedNode] = useState<GraphNode | null>(null);

  useEffect(() => {
    if (focusNodeId) setTargetFocusNode(focusNodeId);
  }, [focusNodeId]);

  const rawGraphData = data as {
    nodes: GraphNode[];
    edges: GraphEdge[];
    stats?: { orphan_count?: number; node_count?: number; edge_count?: number };
    palette?: Record<string, {
      colorId: string;
      lightHex: string;
      darkHex: string;
      border: string;
      text: string;
      namespace: "semantic" | "vault" | "pending";
      label?: string;
      nodeCount?: number;
      active?: boolean;
    }>;
    graphVersion?: number;
    edgesPending?: boolean;
  } | null;

  useEffect(() => {
    if (!targetFocusNode || askOnly || apiUrl === "__demo__" || !rawGraphData) return;
    const matchInGraph = rawGraphData.nodes.find(
      (node) => node.id === targetFocusNode || String(graphNodeRecordId(node)) === targetFocusNode,
    );
    if (matchInGraph) {
      setFetchedFocusedNode(null);
      return;
    }
    const numericMatch = targetFocusNode.match(/(\d+)$/);
    const recordId = numericMatch ? Number(numericMatch[1]) : null;
    if (!recordId || !Number.isSafeInteger(recordId)) return;
    let cancelled = false;
    apiFetch(`${apiUrl}/api/v1/graph/nodes/${recordId}/summary`)
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { id?: number; type?: string; label?: string; title?: string; summary?: string; status?: string; semanticState?: string; confidenceInterval?: { score?: number | null } } | null) => {
        if (cancelled || !payload || typeof payload.id !== "number") return;
        const type = payload.type || "concept";
        setFetchedFocusedNode({
          id: `${type}_${payload.id}`,
          recordId: payload.id,
          type,
          label: payload.label || payload.title || `Node ${payload.id}`,
          title: payload.title || payload.label,
          summary: payload.summary,
          status: payload.status || "suggested",
          semanticState: payload.semanticState,
          confidence: typeof payload.confidenceInterval?.score === "number" ? payload.confidenceInterval.score : undefined,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [apiUrl, askOnly, rawGraphData, targetFocusNode]);

  const graphData = useMemo(() => {
    if (!rawGraphData) return null;
    if (!fetchedFocusedNode) return rawGraphData;
    if (rawGraphData.nodes.some((node) => node.id === fetchedFocusedNode.id || graphNodeRecordId(node) === fetchedFocusedNode.recordId)) {
      return rawGraphData;
    }
    return {
      ...rawGraphData,
      nodes: [...rawGraphData.nodes, fetchedFocusedNode],
    };
  }, [fetchedFocusedNode, rawGraphData]);

  const resolvedFocusedNode = useMemo(() => {
    if (!targetFocusNode || !graphData) return null;
    return graphData.nodes.find(
      (node) => node.id === targetFocusNode || String(graphNodeRecordId(node)) === targetFocusNode,
    ) || null;
  }, [graphData, targetFocusNode]);

  useEffect(() => {
    if (!resolvedFocusedNode || askOnly) return;
    setViewMode("visual");
    setSelectedId(resolvedFocusedNode.id);
  }, [askOnly, resolvedFocusedNode]);
  const relatedInferenceNodes = useMemo(() => resolveRelatedInferenceNodes(inference, graphData), [inference, graphData]);
  const highlightedIds = useMemo(() => relatedInferenceNodes.map((node) => node.id), [relatedInferenceNodes]);
  const graphEdgeTypes = useMemo(
    () => [...new Set((graphData?.edges || []).map((edge) => edge.type || "default"))].sort(),
    [graphData],
  );

  const filtered = useMemo(() => {
    const orphanFilter = typeof window !== "undefined" ? localStorage.getItem("bb_graph_filter_orphans") : null;
    if (orphanFilter) localStorage.removeItem("bb_graph_filter_orphans");
    if (!graphData) return {
      nodes: [],
      edges: [],
      palette: undefined,
      graphVersion: undefined,
    };
    let nodes = graphData.nodes;
    let edges = graphData.edges;
    if (filterType === "brain_view") {
      const base = ["note", "concept", "topic", "entity"];
      const cognitiveTypes = showCognitiveNodes ? ["context", "gap", "insight"] : [];
      nodes = nodes.filter((n) => [...base, ...cognitiveTypes].includes(n.type));
    } else if (filterType === "topics") {
      nodes = nodes.filter((n) => n.type === "topic");
    } else if (filterType !== "all") {
      const typeAliases: Record<string, string[]> = {
        source: ["source", "web_source"],
      };
      nodes = nodes.filter((n) => (typeAliases[filterType] || [filterType]).includes(n.type));
    } else if (layoutMode === "brain") {
      const base = ["note", "concept", "topic", "entity"];
      const cognitiveTypes = showCognitiveNodes ? ["context", "gap", "insight"] : [];
      nodes = nodes.filter((n) => [...base, ...cognitiveTypes].includes(n.type));
    }
    if (filterStatus !== "all") nodes = nodes.filter((n) => (n.status || "suggested") === filterStatus);
    else nodes = nodes.filter((n) => (n.status || "suggested") !== "ignored");
    if (!showInsightNodes && filterType !== "insight") {
      nodes = nodes.filter((n) => n.type !== "insight");
    }
    if (filterProvider !== "all") nodes = nodes.filter((n) => {
      const p = (n.createdBy || "system").toLowerCase();
      if (filterProvider === "ai") return p === "ai" || p.startsWith("subagent");
      if (filterProvider === "deterministic") return p === "system" || p === "deterministic" || p === "backlink" || p === "metadata-parser";
      return p === filterProvider;
    });
    if (filterConfidence > 0) {
      const passing = new Set(nodes
        .filter((node) => typeof node.confidence === "number" && node.confidence >= filterConfidence / 100)
        .map((node) => node.id));
      const sourceTypes = new Set(["note", "vault", "source", "web_source", "attachment"]);
      const adjacentSources = new Set<string>();
      for (const edge of edges) {
        if (passing.has(edge.source)) adjacentSources.add(edge.target);
        if (passing.has(edge.target)) adjacentSources.add(edge.source);
      }
      nodes = nodes.filter((node) => passing.has(node.id) || (sourceTypes.has(node.type) && adjacentSources.has(node.id)));
    }
    if (orphanFilter === "1") {
      const degree = new Map<string, number>();
      for (const n of graphData.nodes) degree.set(n.id, 0);
      for (const e of graphData.edges) {
        degree.set(e.source, (degree.get(e.source) || 0) + 1);
        degree.set(e.target, (degree.get(e.target) || 0) + 1);
      }
      nodes = nodes.filter((n) => (degree.get(n.id) || 0) === 0);
    }
    if (resolvedFocusedNode && !nodes.some((n) => n.id === resolvedFocusedNode.id)) {
      nodes = [...nodes, resolvedFocusedNode];
    }
    const nids = new Set(nodes.map((n) => n.id));
    edges = edges.filter((e) => nids.has(e.source) && nids.has(e.target));
    return {
      nodes,
      edges,
      palette: graphData.palette,
      graphVersion: graphData.graphVersion,
      edgesPending: Boolean(graphData.edgesPending),
    };
  }, [graphData, filterType, filterStatus, filterProvider, filterConfidence, layoutMode, resolvedFocusedNode, showCognitiveNodes, showInsightNodes]);

  const selectedNode = selectedId
    ? graphData?.nodes.find((n) => n.id === selectedId) ?? null
    : null;
  function changeLayout(mode: GraphLayoutMode) {
    setLayoutMode(mode);
    if (typeof window !== "undefined") localStorage.setItem("bb_graph_layout", mode);
    setPan({ x: 0, y: 0 });
    setZoom(1);
  }

  function toggleInsightNodes() {
    if (showInsightNodes && selectedNode?.type === "insight") {
      setSelectedId(null);
    }
    setShowInsightNodes((value) => {
      const next = !value;
      if (typeof window !== "undefined") {
        localStorage.setItem("bb_graph_show_insight_nodes", next ? "1" : "0");
      }
      return next;
    });
  }

  useEffect(() => {
    if (apiUrl === "__demo__") return;
    apiFetch(`${apiUrl}/api/v1/settings/graph/config`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((config) => {
        const configured = config.default_layout;
        const mode = configured === "default" ? "brain" : configured as GraphLayoutMode;
        if (!mode || typeof window === "undefined" || localStorage.getItem("bb_graph_layout")) return;
        setLayoutMode(mode);
      })
      .catch(() => {});
  }, [apiUrl]);

  useEffect(() => {
    if (!askOnly || Boolean(editorTarget) || apiUrl === "__demo__") return;
    let cancelled = false;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    setSuggestionsLoading(true);
    const loadSuggestions = async (attempt: number) => {
      try {
        const payload = await readResource<AskSuggestionPayload>(`${apiUrl}/api/v1/ask/suggestions?limit=16`);
        if (cancelled) return;
        setAskSuggestions(payload);
        if (payload.generation === "graph_context" && attempt < 3) {
          refreshTimer = setTimeout(() => void loadSuggestions(attempt + 1), 15_000);
        }
      } catch {
        if (!cancelled && attempt === 0) {
          setAskSuggestions({ questions: [], topics: [], graph: { nodes: 0, edges: 0 } });
        }
      } finally {
        if (!cancelled && attempt === 0) setSuggestionsLoading(false);
      }
    };
    void loadSuggestions(0);
      return () => {
      cancelled = true;
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [apiUrl, askOnly, editorTarget]);

  useEffect(() => {
    if (apiUrl === "__demo__" || typeof window === "undefined") return;
    const savedSessionId = sessionStorage.getItem("bb_flow_session_id");
    if (!savedSessionId) return;
    let cancelled = false;
    apiFetch(`${apiUrl}/api/v1/ask/sessions/${savedSessionId}`)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((payload) => {
        if (cancelled || !payload.session?.active) return;
        setFlowSessionId(payload.session.id);
        setFlowTurns(payload.turns || []);
        setFlowActive(true);
      })
      .catch(() => sessionStorage.removeItem("bb_flow_session_id"));
    return () => {
      cancelled = true;
    };
  }, [apiUrl]);

  useEffect(() => {
    if (!researchRun || !["pending", "running"].includes(researchRun.status)) return;
    const timer = window.setTimeout(async () => {
      const response = await apiFetch(`${apiUrl}/api/v1/graph/research-runs/${researchRun.id}`);
      if (!response.ok) {
        setResearchStatus("Could not refresh online research progress.");
        return;
      }
      const payload = await response.json();
      const next = payload.run as ResearchRun;
      setResearchRun(next);
      if (next.status === "completed") {
        setResearchStatus(`Research completed. ${next.completedQueries} queries checked.`);
        reload();
      } else if (next.status === "cancelled") {
        setResearchStatus("Online research cancelled.");
      } else if (next.status === "failed") {
        setResearchStatus(next.error || "Online research failed.");
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [apiUrl, reload, researchRun]);

  useEffect(() => {
    if (apiUrl === "__demo__") {
      setResearchModeEnabled(false);
      return;
    }
    apiFetch(`${apiUrl}/api/v1/settings`)
      .then((r) => r.json())
      .then((payload) => {
        const item = (payload.settings || []).find((setting: { key: string; value: string }) => setting.key === "research_mode_enabled");
        setResearchModeEnabled(item?.value === "true");
      })
      .catch(() => setResearchModeEnabled(false));
  }, [apiUrl]);

  function centerNode(id: string) {
    openNodeDetail(id);
  }

  function rememberGraphState() {
    sessionStorage.setItem("bb_graph_return_state", JSON.stringify({
      zoom,
      pan,
      filterType,
      filterStatus,
      filterProvider,
      filterConfidence,
      layoutMode,
      viewMode,
    }));
  }

  function openNodeDetail(id: string) {
    const node = graphData?.nodes.find((item) => item.id === id);
    const recordId = graphNodeRecordId(node);
    if (!recordId) return;
    rememberGraphState();
    window.location.assign(appPath(`/graph/nodes/${recordId}`));
  }

  function prepareNodeDetail(id: string) {
    const node = graphData?.nodes.find((item) => item.id === id);
    if (!graphNodeRecordId(node)) return;
    setSelectedId(id);
    rememberGraphState();
  }

  async function expandGraph() {
    if (apiUrl === "__demo__") return;
    await apiFetch(`${apiUrl}/api/v1/graph/expand`, { method: "POST" });
    reload();
  }

  async function runInference(questionOverride?: string) {
    const text = (questionOverride ?? query).trim();
    if (!text || apiUrl === "__demo__" || inferenceRunningRef.current || flowExitingRef.current) return;
    // Ready before the answer is, and never downloaded just to see the graph.
    void loadAskMarkdown().catch(() => undefined);
    inferenceRunningRef.current = true;
    const requestId = ++inferenceRequestIdRef.current;
    if (questionOverride) setQuery(text);
    setInferLoading(true);
    setInferenceSaveStatus("");
    setAskFeedback("");
    try {
      if (flowActive && flowSessionId) {
        const response = await apiFetch(`${apiUrl}/api/v1/ask/sessions/${flowSessionId}/turns`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: text }),
        });
        const payload = await response.json().catch(() => ({}));
        if (inferenceRequestIdRef.current !== requestId) return;
        if (!response.ok) {
          const detail = payload.detail;
          if (response.status === 503 && typeof detail === "object" && detail?.code === "provider_unavailable") {
            setInference({
              status: "provider_unavailable",
              question: text,
              answer: detail.message || "The configured AI provider did not return an answer.",
            });
            return;
          }
          throw new Error(typeof detail === "string" ? detail : `Flow failed (HTTP ${response.status}).`);
        }
        const userTurn = payload.userTurn as FlowTurn;
        const assistantTurn = payload.assistantTurn as FlowTurn;
        setFlowTurns((current) => [...current, userTurn, assistantTurn]);
        setInference({
          status: assistantTurn.status === "completed" ? "answered" : assistantTurn.status,
          question: text,
          answer: assistantTurn.content,
          evidence: assistantTurn.evidenceIds,
          references: assistantTurn.references,
          provider: assistantTurn.provider,
          model: assistantTurn.model,
        });
        setQuery("");
        return;
      }
      const response = await apiFetch(`${apiUrl}/api/v1/graph/infer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text }),
      });
      const payload = await response.json().catch(() => ({}));
      if (inferenceRequestIdRef.current !== requestId) return;
      if (!response.ok) {
        const detail = payload.detail;
        if (response.status === 503 && typeof detail === "object" && detail?.code === "provider_unavailable") {
          setInference({
            status: "provider_unavailable",
            question: text,
            answer: detail.message || "The configured AI provider did not return an answer.",
          });
          return;
        }
        const message = typeof detail === "string"
          ? detail
          : `Graph inference failed (HTTP ${response.status}).`;
        throw new Error(message);
      }
      setInference(payload as InferenceResult);
    } catch (error) {
      if (inferenceRequestIdRef.current !== requestId) return;
      setInference({
        status: "error",
        question: text,
        answer: error instanceof Error ? error.message : "Could not query the graph right now.",
      });
    } finally {
      if (inferenceRequestIdRef.current === requestId) {
        inferenceRunningRef.current = false;
        setInferLoading(false);
      }
    }
  }

  async function recordAskFeedback(action: "upvoted" | "downvoted") {
    if (apiUrl === "__demo__" || askFeedback === action) return;
    const assistantTurn = [...flowTurns].reverse().find((turn) => turn.role === "assistant");
    const endpoint = flowActive && flowSessionId && assistantTurn
      ? `${apiUrl}/api/v1/ask/sessions/${flowSessionId}/turns/${assistantTurn.id}/feedback`
      : inference?.inferenceId
        ? `${apiUrl}/api/v1/graph/inferences/${inference.inferenceId}/feedback`
        : "";
    if (!endpoint) return;
    try {
      const response = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (!response.ok) throw new Error("Answer feedback could not be recorded.");
      setAskFeedback(action);
    } catch {
      setAskFeedback("error");
    }
  }

  async function startFlow() {
    if (apiUrl === "__demo__" || flowActive || flowStartingRef.current || flowExitingRef.current) return;
    flowStartingRef.current = true;
    const previousQuery = query;
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/ask/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "flow",
          title: previousQuery.trim().slice(0, 120),
          inference_id: inference?.inferenceId,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.session?.id) {
        setInferenceSaveStatus(typeof payload.detail === "string" ? payload.detail : "Could not start Flow.");
        return;
      }
      setFlowSessionId(payload.session.id);
      setFlowTurns(payload.turns || []);
      setFlowActive(true);
      setQuery((current) => current === previousQuery ? "" : current);
      sessionStorage.setItem("bb_flow_session_id", payload.session.id);
      requestAnimationFrame(() => askInputRef.current?.focus());
    } catch {
      setInferenceSaveStatus("Could not start Flow. Your question is still in the input; please retry.");
    } finally {
      flowStartingRef.current = false;
    }
  }

  async function exitFlow() {
    if (flowExitingRef.current) return;
    flowExitingRef.current = true;
    const wasRunning = inferenceRunningRef.current;
    inferenceRequestIdRef.current += 1;
    inferenceRunningRef.current = false;
    setInferLoading(false);
    if (flowSessionId) {
      try {
        if (wasRunning) {
          await apiFetch(`${apiUrl}/api/v1/ask/sessions/${flowSessionId}/cancel`, { method: "POST" });
        }
        const response = await apiFetch(`${apiUrl}/api/v1/ask/sessions/${flowSessionId}/close`, { method: "POST" });
        if (!response.ok) throw new Error("Flow could not be closed.");
      } catch {
        setInferenceSaveStatus("Could not close Flow. Please retry.");
        flowExitingRef.current = false;
        return;
      }
    }
    setFlowSessionId(null);
    setFlowTurns([]);
    setFlowActive(false);
    sessionStorage.removeItem("bb_flow_session_id");
    flowExitingRef.current = false;
  }

  async function cancelFlowRequest() {
    if (!flowSessionId || !inferenceRunningRef.current) return;
    inferenceRequestIdRef.current += 1;
    inferenceRunningRef.current = false;
    setInferLoading(false);
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/ask/sessions/${flowSessionId}/cancel`, { method: "POST" });
      if (!response.ok) throw new Error("Flow request cancellation was not confirmed.");
      setInferenceSaveStatus("Flow request cancelled.");
    } catch {
      setInferenceSaveStatus("Cancellation was not confirmed. Refresh Flow to check its status.");
    }
  }

  async function startOnlineResearch() {
    if (apiUrl === "__demo__" || !researchModeEnabled) {
      setResearchStatus("Enable Research Mode in Settings to check online sources.");
      return;
    }
    const response = await apiFetch(`${apiUrl}/api/v1/graph/research-runs`, { method: "POST" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.run) {
      setResearchStatus(payload.detail || "Could not start online research.");
      return;
    }
    setResearchRun(payload.run as ResearchRun);
    setResearchStatus("Online research queued.");
  }

  async function cancelOnlineResearch() {
    if (!researchRun) return;
    const response = await apiFetch(`${apiUrl}/api/v1/graph/research-runs/${researchRun.id}/cancel`, { method: "POST" });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.run) setResearchRun(payload.run as ResearchRun);
    setResearchStatus("Online research cancelled.");
  }

  async function saveInferenceAsInsight() {
    const text = inference?.question || query.trim();
    if (!text || (!inference?.inferenceId && !flowSessionId)) return;
    if (apiUrl === "__demo__") return;
    setInferenceSaving(true);
    setInferenceSaveStatus(flowActive ? "Saving Flow answer as insight..." : "Saving inference as insight...");
    try {
      const response = flowActive && flowSessionId && !inference?.inferenceId
        ? await apiFetch(`${apiUrl}/api/v1/ask/sessions/${flowSessionId}/insight`, { method: "POST" })
        : await apiFetch(`${apiUrl}/api/v1/insights/from-inference`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ inferenceId: inference?.inferenceId }),
          });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setInferenceSaveStatus(payload.detail || "Could not save this inference.");
        return;
      }
      if (payload.status === "created" || payload.status === "existing") {
        if (payload.status === "created" && payload.insight?.id) queueManualInsight(apiUrl, Number(payload.insight.id));
        setInference((current) => current ? { ...current, status: "saved_as_insight" } : current);
        setInferenceSaveStatus(`Saved as insight: ${payload.insight?.title || text}`);
        reload();
        return;
      }
      setInferenceSaveStatus(payload.status ? `Save result: ${payload.status}` : "Could not save this inference.");
    } catch {
      setInferenceSaveStatus("Could not save this inference.");
    } finally {
      setInferenceSaving(false);
    }
  }


  const activeFilterCount = [
    filterType !== "brain_view",
    filterStatus !== "all",
    filterProvider !== "all",
    filterConfidence > 0,
  ].filter(Boolean).length;

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <div className={`bb-graph-toolbar relative z-40 shrink-0 border-b border-border bg-panel px-3 py-2.5 text-xs lg:px-4 ${askOnly ? "is-ask-only" : ""}`} style={askOnly && editorTarget ? { display: "none" } : undefined}>
        <div className="bb-graph-toolbar__left">
          {!askOnly && <button className="bb-icon-button" onClick={onClose} aria-label="Back" title="Back">
            <ArrowLeft className="size-4" />
          </button>}
          {!askOnly && <div className="mr-1 min-w-0">
            <h2 className="text-[0.9375rem] font-semibold leading-5 text-foreground">{t("graphTitle")}</h2>
            {graphData && (
              <div className="text-xs tabular-nums text-muted">
                {graphData.nodes.length.toLocaleString()} {t("nodes").toLowerCase()} · {graphData.edges.length.toLocaleString()} {t("edges").toLowerCase()}{(graphData.stats?.orphan_count ?? 0) > 0 ? ` · ${graphData.stats?.orphan_count} ${t("orphans").toLowerCase()}` : ""}
              </div>
            )}
          </div>}
          {askOnly && <div className="flex flex-nowrap items-center gap-2">
            <button className="bb-action inline-flex h-8 items-center gap-1.5 whitespace-nowrap px-2.5 text-2xs" onClick={onOpenHome || onClose}><Home className="size-3.5 shrink-0" /><span>Home</span></button>
            <button className="bb-action inline-flex h-8 items-center gap-1.5 whitespace-nowrap px-2.5 text-2xs" onClick={onOpenGraph || (() => router.push(appPath("/brain?graph=open") as Route))}><Network className="size-3.5 shrink-0" /><span>Graph</span></button>
          </div>}
        </div>
        {!askOnly && <form
          className={`bb-graph-toolbar__ask bb-ask-bar relative z-50 !min-h-11 !rounded-[14px] !py-1 !pl-3 !pr-1 !shadow-none ${flowActive ? "is-flow" : ""}`}
          aria-label="Ask your knowledge graph"
          onSubmit={(e) => {
            e.preventDefault();
            runInference();
          }}
        >
          {flowActive
            ? <span className="bb-chip shrink-0 !min-h-6 !px-2 !text-xs">Flow</span>
            : <Sparkles className="size-4 shrink-0 text-accent" aria-hidden="true" />}
          <input
            ref={askInputRef}
            type="text"
            aria-label="Question"
            className="h-9 w-0 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-soft focus-visible:outline-none"
            placeholder="Ask your graph about a note, concept, or connection…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <VoicePromptButton value={query} onChange={setQuery} className="h-9 w-9" />
          {!askOnly && <button
            type="button"
            className="bb-icon-button !size-9"
            aria-label="Open Ask workspace"
            title="Open Ask workspace"
            onClick={() => router.push(appPath(`/ask${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""}`) as Route)}
          ><MessageSquareText className="size-4" aria-hidden="true" /></button>}
          <button
            type="submit"
            className="bb-action bb-action--primary h-9 min-w-16 shrink-0 px-4 text-sm font-semibold"
            disabled={inferLoading || !query.trim()}
          >
            {inferLoading ? "Thinking" : t("ask")}
          </button>
          {flowActive && inferLoading && (
            <button type="button" className="bb-action bb-action--quiet h-9 px-3 text-sm" onClick={cancelFlowRequest}>
              Cancel
            </button>
          )}
        </form>}
        {!askOnly && (
          <div className="bb-graph-toolbar__right">
            <div className="bb-segmented" role="group" aria-label="Graph view">
              <button type="button" aria-pressed={viewMode === "visual"} className={viewMode === "visual" ? "is-active" : ""} onClick={() => { setViewMode("visual"); localStorage.setItem("bb_graph_view_mode", "visual"); }} aria-label="Visual graph" title="Visual graph"><Network className="size-4" aria-hidden="true" /></button>
              <button type="button" aria-pressed={viewMode === "list"} className={viewMode === "list" ? "is-active" : ""} onClick={() => { setViewMode("list"); localStorage.setItem("bb_graph_view_mode", "list"); }} aria-label="Graph list" title="Graph list"><List className="size-4" aria-hidden="true" /></button>
            </div>
            <label className="bb-compact-select" title="Graph layout">
              <LayoutDashboard className="size-3.5" />
              <select value={layoutMode} onChange={(e) => changeLayout(e.target.value as GraphLayoutMode)} aria-label="Graph layout">
                <option value="brain">{t("layoutBrain")}</option>
                <option value="radial">{t("layoutRadial")}</option>
                <option value="type">{t("layoutType")}</option>
                <option value="connections">{t("layoutConnections")}</option>
              </select>
            </label>
            <button className="bb-icon-button" onClick={() => { setSelectedId(null); graphCameraRef.current?.fit(); }} aria-label={t("center")} title={t("center")}><Focus className="size-4" /></button>
            <div className="relative">
              <button className={`bb-toolbar-menu ${activeFilterCount ? "bb-action--active" : ""}`} onClick={() => { setShowFilters((value) => !value); setShowGraphActions(false); }} aria-expanded={showFilters}><Filter className="size-3.5" /><span>Filters</span>{activeFilterCount > 0 && <span className="bb-count">{activeFilterCount}</span>}<ChevronDown className="size-3" /></button>
              {showFilters && (
                <div className="bb-toolbar-popover right-0 w-[min(92vw,420px)]" role="dialog" aria-label="Graph filters">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <GraphFilter label="Node type" value={filterType} onChange={setFilterType} options={[["brain_view", t("filterBrainView")], ["topics", t("filterTopics")], ["note", t("filterNote")], ["concept", t("filterConcept")], ["entity", t("filterEntity")], ["context", t("filterContext")], ["insight", t("filterInsight")], ["gap", t("filterGap")], ["attachment", t("filterAttachment")], ["study_path", t("filterStudyPath")], ["cluster", t("filterCluster")], ["source", t("filterSource")]]} />
                    <GraphFilter label="Status" value={filterStatus} onChange={setFilterStatus} options={[["all", "All statuses"], ["suggested", t("suggested")], ["confirmed", t("confirmed")], ["ignored", t("ignored")]]} />
                    <GraphFilter label="Origin" value={filterProvider} onChange={setFilterProvider} options={[["all", "All origins"], ["ai", t("ai")], ["deterministic", t("system")], ["backlink", t("backlink")]]} />
                    <GraphFilter label="Minimum confidence" value={String(filterConfidence)} onChange={(value) => setFilterConfidence(Number(value))} options={[["0", "Any confidence"], ["90", "90%+"], ["70", "70%+"], ["50", "50%+"]]} />
                  </div>
                  <button className="bb-action mt-3 h-8 px-3 text-2xs" onClick={() => { setFilterType("brain_view"); setFilterStatus("all"); setFilterProvider("all"); setFilterConfidence(0); }}>Clear filters</button>
                </div>
              )}
            </div>
            <div className="relative">
              <button className="bb-toolbar-menu" onClick={() => { setShowGraphActions((value) => !value); setShowFilters(false); }} aria-expanded={showGraphActions}><Sparkles className="size-3.5" /><span>Knowledge</span><ChevronDown className="size-3" /></button>
              {showGraphActions && (
                <div className="bb-toolbar-popover right-0 w-[min(92vw,360px)]" role="menu" aria-label="Knowledge actions">
                  <ToolbarAction icon={<RefreshCw className="size-4" />} title="Refresh graph" description="Recalculate the graph from current vault evidence." onClick={() => { setShowGraphActions(false); void expandGraph(); }} />
                  <ToolbarAction icon={<Lightbulb className="size-4" />} title={showInsightNodes ? "Hide insight proposals" : "Show insight proposals"} description="Review AI-proposed knowledge before accepting it." onClick={() => { setShowGraphActions(false); toggleInsightNodes(); }} />
                  <ToolbarAction icon={<BrainCircuit className="size-4" />} title="Research Gaps" description={researchModeEnabled ? "Investigate unresolved or low-confidence graph areas using external sources." : "External research is off. Enable Research Mode in Settings first."} disabled={!researchModeEnabled || ["pending", "running"].includes(researchRun?.status || "")} onClick={() => { setShowGraphActions(false); void startOnlineResearch(); }} />
                  <ToolbarAction icon={<BookOpen className="size-4" />} title="Legend" description="Open node geometry and ontology edge meanings." onClick={() => { setShowGraphActions(false); setShowLegend(true); }} />
                </div>
              )}
            </div>
            {flowActive && <button type="button" className="bb-action h-9 px-3 text-sm" onClick={exitFlow}>Exit Flow · {Math.floor(flowTurns.length / 2)}</button>}
          </div>
        )}
      </div>

      {graphMutationStatus && !askOnly && (
        <div className="bb-graph-banner" role="status" aria-live="polite">
          <RefreshCw className={`size-3.5 ${graphMutationStatus.phase === "failed" ? "text-danger" : "text-accent"} ${graphMutationStatus.phase === "working" ? "animate-spin" : ""}`} />
          <span className="font-medium text-foreground">{graphMutationStatus.message}</span>
          {graphMutationStatus.impact?.invalidatedInsights ? <span className="text-muted">{graphMutationStatus.impact.invalidatedInsights} dependent insight{graphMutationStatus.impact.invalidatedInsights === 1 ? "" : "s"} invalidated</span> : null}
          {graphMutationStatus.phase !== "working" && <button type="button" className="bb-action bb-action--quiet ml-auto h-8 px-3 text-xs" onClick={() => setGraphMutationStatus(null)}>Dismiss</button>}
        </div>
      )}

      {!askOnly && (graphPipeline.active > 0 || graphPipeline.degraded > 0) && (
        <div className="bb-graph-banner" role="status">
          {apiUrl !== "__demo__" ? <AgentsAtWork apiUrl={apiUrl} limit={5} /> : null}
          <span className="font-medium text-foreground">
            {graphPipeline.active > 0 ? `${graphPipeline.active} note${graphPipeline.active === 1 ? "" : "s"} being added to the graph` : "Graph enrichment needs attention"}
          </span>
          {graphPipeline.active > 0 && graphPipeline.estimatedRemainingSeconds != null && <span className="text-muted">{formatGraphEtaRange(graphPipeline.estimatedRemainingSeconds, graphPipeline.estimatedRemainingSecondsP95)}</span>}
          {graphPipeline.degraded > 0 && <button type="button" className="bb-action bb-action--danger ml-auto h-8 px-3 text-xs" onClick={() => router.push(appPath("/activity") as Route)}>{graphPipeline.degraded} failed pipeline{graphPipeline.degraded === 1 ? "" : "s"}</button>}
        </div>
      )}

      {["pending", "running"].includes(researchRun?.status || "") && !askOnly && (
        <div className="flex items-center gap-3 border-b border-border bg-surface px-4 py-2 text-2xs" role="status">
          <BrainCircuit className="size-4 text-accent" />
          <span className="font-medium text-foreground">Researching knowledge gaps</span>
          <span className="text-muted">{researchRun?.progress || 0}% · external sources enabled</span>
          <button className="bb-action ml-auto h-7 px-2.5 text-2xs" onClick={cancelOnlineResearch}>Cancel</button>
        </div>
      )}

      {researchStatus && !askOnly && (
        <div className="border-b border-border/40 bg-surface px-4 py-1.5 text-center text-2xs text-muted" role="status">
          {researchStatus}
        </div>
      )}

      {inference && !askOnly && (
        <div className="border-b border-border/40 bg-panel/80 px-4 py-3">
          <div className="mx-auto max-w-5xl rounded-xl border border-border/50 bg-surface/70 p-3">
            <div className="mb-1 flex items-center gap-2">
              <span className={`text-2xs font-semibold ${inference.status === "provider_unavailable" ? "text-danger" : "text-accent"}`}>
                {inference.status === "provider_unavailable" ? "Provider unavailable" : t("graphInference")}
              </span>
              <span className="rounded-full bg-panel px-2 py-0.5 text-2xs text-muted">{inference.status}</span>
            </div>
            <AskMarkdown content={inference.answer} references={inference.references} className={["error", "provider_unavailable"].includes(inference.status) ? "text-danger" : "text-foreground"} />
            {["error", "provider_unavailable"].includes(inference.status) && (
              <p className="mt-2 rounded-lg bg-panel px-2 py-1 text-2xs text-muted">
                No BerryBrain answer was created. Retry the request or review the active provider and model in Settings.
              </p>
            )}
            {inference.status !== "provider_unavailable" && !!inference.relatedNodes?.length && (
              <div className="mt-2 flex flex-wrap gap-1">
                {relatedInferenceNodes.map((node) => (
                  <button
                    key={node.id}
                    className="rounded-full bg-panel px-2 py-1 text-2xs text-muted hover:text-foreground"
                    onClick={() => {
                      centerNode(node.id);
                    }}
                  >
                    {node.label}
                  </button>
                ))}
              </div>
            )}
            {inference.status !== "provider_unavailable" && !!inference.evidence?.length && (
              <div className="mt-2 space-y-1 text-2xs text-muted">
                <div className="text-2xs font-medium text-muted-soft">{t("evidence")}</div>
                {inference.evidence.slice(0, 4).map((item, index) => (
                  <div key={index} className="rounded-lg bg-panel/70 px-2 py-1">
                    {formatInferenceEvidence(item)}
                  </div>
                ))}
              </div>
            )}
            <AskReferenceList references={inference.references} />
            {(inference.provider || inference.model) && (
              <div className="mt-1 text-2xs text-muted-soft">
                {t("ai")}: {inference.provider || "provider"} {inference.model ? `· ${inference.model}` : ""}{inference.fallbackUsed ? " · fallback after primary failure" : ""}
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-1">
              {!flowActive && !["error", "provider_unavailable"].includes(inference.status) && (
                <button className="bb-action px-3 py-1 text-2xs font-semibold text-violet-600" onClick={startFlow}>
                  Continue in Flow
                </button>
              )}
              {inference.status === "provider_unavailable" && (
                <button className="bb-action px-3 py-1 text-2xs font-semibold" onClick={() => void runInference(inference.question)}>
                  <RefreshCw className="mr-1 inline size-3" />Retry
                </button>
              )}
              {inference.status === "provider_unavailable" && onOpenSettings && (
                <button className="bb-action px-3 py-1 text-2xs font-semibold" onClick={onOpenSettings}>
                  <Settings className="mr-1 inline size-3" />Open Settings
                </button>
              )}
              <button
                className="bb-action px-3 py-1 text-2xs disabled:cursor-not-allowed disabled:opacity-50"
                disabled={
                  inferenceSaving
                  || inference.status === "saved_as_insight"
                  || (!inference.inferenceId && !flowSessionId)
                  || !["answered", "success", "sufficient_evidence", "insufficient_evidence"].includes(inference.status)
                }
                title={
                  inference.status === "insufficient_evidence"
                    ? "Create a knowledge gap from this unanswered question"
                    : "Create a grounded knowledge insight from this answer"
                }
                onClick={saveInferenceAsInsight}
              >
                {inferenceSaving ? "Creating..." : inference.status === "saved_as_insight" ? "Insight created" : "Create insight"}
              </button>
              <button className="bb-action px-3 py-1 text-2xs" onClick={() => setInference(null)}>{t("close")}</button>
            </div>
            {inferenceSaveStatus && (
              <div className="mt-2 rounded-lg bg-panel/70 px-2 py-1 text-2xs text-muted">
                {inferenceSaveStatus}
              </div>
            )}
          </div>
        </div>
      )}

      {askOnly ? (() => {
        const thread = flowTurns.length > 0 || Boolean(inference) || inferLoading;
        const failedAnswer = inference ? ["error", "provider_unavailable"].includes(inference.status) : false;
        const inFlowThread = flowTurns.length > 0;
        const composer = (
          <form
            className={`bb-ask-composer ${flowActive ? "is-flow" : ""}`}
            aria-label="Ask your knowledge graph"
            onSubmit={(event) => {
              event.preventDefault();
              if (!query.trim() || inferLoading) return;
              void runInference();
              // The question moves into the conversation; the box is free for the next one.
              setPendingQuestion(query.trim());
              setQuery("");
            }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <input
                ref={askInputRef}
                type="text"
                aria-label="Question"
                className="h-12 min-w-0 flex-1 bg-transparent px-2 text-base text-foreground outline-none placeholder:text-muted-soft"
                placeholder={thread ? (flowActive ? "Ask your graph a follow-up…" : "Ask your graph another question…") : "Ask your graph about its content or structure…"}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                autoComplete="off"
              />
              <VoicePromptButton value={query} onChange={setQuery} className="h-10 w-10" />
              <button
                type="submit"
                className="bb-action bb-action--primary h-10 shrink-0 px-5 text-sm font-semibold"
                disabled={inferLoading || !query.trim()}
              >
                {inferLoading ? "Thinking" : "Ask"}
              </button>
            </div>
            {flowActive && (
              <div className="mt-1.5 flex items-center justify-between gap-3 border-t border-border px-2 pt-1.5 text-xs text-muted">
                <span className="flex items-center gap-1.5"><span className="bb-dot" style={{ color: "#8B6F9F" }} aria-hidden="true" />Flow keeps the conversation as context</span>
                <div className="flex gap-3">
                  {inferLoading && <button type="button" className="font-semibold text-accent-ink" onClick={cancelFlowRequest}>Cancel response</button>}
                  <button type="button" className="font-semibold hover:text-foreground" onClick={exitFlow}>Exit Flow · {Math.floor(flowTurns.length / 2)}</button>
                </div>
              </div>
            )}
          </form>
        );
        const suggestions = variedSuggestions(askSuggestions?.questions || [], 4);
        return (
        <div className={`flex flex-1 flex-col overflow-y-auto bg-background ${editorTarget ? "px-4 pt-5 sm:px-5" : "px-4 pt-8 sm:px-6 lg:px-10"}`}>
          <div className={`mx-auto flex w-full flex-1 flex-col ${thread ? "max-w-5xl" : "max-w-3xl"}`}>
            {!thread ? (
              <section className="flex flex-1 flex-col justify-center pb-16 text-center" aria-labelledby="ask-workspace-title">
                <div className="bb-ask-hero-agent mx-auto mb-3" aria-hidden="true"><AgentSprite agent="researcher" state="idle" /></div>
                <h1 id="ask-workspace-title" className={`bb-rise font-semibold tracking-tight text-foreground ${editorTarget ? "text-2xl" : "text-3xl sm:text-[2.5rem]"}`}>Ask BerryBrain</h1>
                <p className="bb-rise mx-auto mt-2 max-w-xl text-base leading-7 text-muted" style={{ "--i": 1 } as React.CSSProperties}>
                  Answers come from your notes and your graph, with the sources beside them.
                </p>
                <div className="bb-rise mt-7 text-left" style={{ "--i": 2 } as React.CSSProperties}>{composer}</div>
                <AskDraftRecovery apiUrl={apiUrl} />
                <AskFailedRecovery apiUrl={apiUrl} />
                {!editorTarget && (suggestionsLoading || suggestions.length > 0) && (
                  <section className="bb-rise mt-8 text-left" style={{ "--i": 3 } as React.CSSProperties} aria-label="Suggested questions">
                    <h2 className="mb-3 flex items-baseline justify-between gap-3 text-sm font-semibold text-foreground">
                      Suggested next questions
                      {askSuggestions && <span className="text-xs font-normal text-muted">{askSuggestions.graph.nodes.toLocaleString()} nodes · {askSuggestions.graph.edges.toLocaleString()} relationships</span>}
                    </h2>
                    {suggestionsLoading ? (
                      <div className="grid gap-2 sm:grid-cols-2">{[0, 1, 2, 3].map((index) => <div key={index} className="bb-skeleton h-[4.5rem]" />)}</div>
                    ) : (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {suggestions.map((item) => (
                          <button key={item.id} type="button" className="bb-ask-suggestion" onClick={() => { setQuery(item.prompt); askInputRef.current?.focus(); }}>
                            <span className="text-xs font-medium text-accent-ink">{item.topic}</span>
                            <span className="mt-0.5 line-clamp-2 text-sm leading-6 text-foreground">{item.prompt}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </section>
                )}
                {!editorTarget && (askSuggestions?.topics.length || 0) > 0 && (
                  <section className="bb-rise mt-6 text-left" style={{ "--i": 4 } as React.CSSProperties} aria-label="Graph topics">
                    <h2 className="mb-2 text-xs font-medium text-muted">Or start from a topic</h2>
                    <div className="flex flex-wrap gap-1.5">
                      {askSuggestions?.topics.slice(0, 14).map((topic) => (
                        <button key={topic} type="button" className="bb-chip hover:!text-foreground" onClick={() => { setQuery(topic); askInputRef.current?.focus(); }}>{topic}</button>
                      ))}
                    </div>
                  </section>
                )}
              </section>
            ) : (
              <>
                <header className="mb-6 flex items-center justify-between gap-3">
                  <h1 id="ask-workspace-title" className="flex items-center gap-2 text-lg font-semibold">Ask BerryBrain
                    {flowActive && <span className="bb-chip !min-h-0 text-2xs">Flow</span>}
                  </h1>
                  <button type="button" className="bb-action bb-action--quiet px-3 text-sm" onClick={() => { if (flowActive) exitFlow(); setInference(null); setQuery(""); askInputRef.current?.focus(); }}>
                    <Plus className="size-4" aria-hidden="true" />New question
                  </button>
                </header>
                <AskDraftRecovery apiUrl={apiUrl} />
                <AskFailedRecovery apiUrl={apiUrl} />

                <div className="flex-1 space-y-6 pb-6">
                  {inFlowThread && (
                    <section className="space-y-6" aria-label="Ask conversation">
                      {flowTurns.map((turn) => turn.role === "user" ? (
                        <p key={turn.id} className="bb-ask-question">{turn.content}</p>
                      ) : (
                        <article key={turn.id} className="bb-ask-answer">
                          <p className="bb-ask-answer__by"><BerryAvatar />BerryBrain</p>
                          <AskMarkdown content={turn.content} references={turn.references} className="text-foreground" />
                          <AskReferenceList references={turn.references} />
                          {(turn.provider || turn.model) && <p className="mt-2 text-xs text-muted">{turn.provider || "provider"}{turn.model ? ` · ${turn.model}` : ""}{turn.fallbackUsed ? ` · fallback used (${turn.fallbackReason?.replaceAll("_", " ") || "primary unavailable"})` : ""}</p>}
                        </article>
                      ))}
                    </section>
                  )}

                  {!inFlowThread && !inferLoading && inference?.question && <p className="bb-ask-question">{inference.question}</p>}
                  {inferLoading && pendingQuestion && !(flowTurns[flowTurns.length - 1]?.role === "user" && flowTurns[flowTurns.length - 1]?.content === pendingQuestion) && (
                    <p className="bb-ask-question">{pendingQuestion}</p>
                  )}

                  {inference && !inferLoading && (
                    <section className={`grid gap-6 ${!failedAnswer && (inference.references?.length || relatedInferenceNodes.length || inference.evidence?.length) ? "xl:grid-cols-[minmax(0,1fr)_17rem]" : ""}`}
                      aria-label={inference.status === "provider_unavailable" ? "Ask unavailable" : "Graph answer"} aria-live="polite">
                      <article className={`bb-ask-answer ${failedAnswer ? "is-failed" : ""}`}>
                        {!inFlowThread && (
                          <div className="mb-3 flex flex-wrap items-center gap-2">
                            <p className={`bb-ask-answer__by !mb-0 ${failedAnswer ? "!text-danger" : ""}`}>
                              {failedAnswer ? <AlertTriangle className="size-4" aria-hidden="true" /> : <BerryAvatar />}
                              {inference.status === "provider_unavailable" ? "Provider unavailable" : "BerryBrain answer"}
                            </p>
                            {inference.activeSkills?.map((skill) => (
                              <span key={skill.id} data-testid="active-skill-badge" className="bb-chip !min-h-0 gap-1 text-2xs" title={`Skill triggered automatically: ${skill.name}`}>
                                <Sparkles className="size-3" aria-hidden="true" />Skill: {skill.name}
                              </span>
                            ))}
                          </div>
                        )}
                        {!inFlowThread && <AskMarkdown content={inference.answer} references={inference.references} className={failedAnswer ? "text-danger" : "text-foreground"} />}
                        {inference.status === "provider_unavailable" && (
                          <p className="mt-2 text-sm leading-6 text-muted">No answer was created or added to the conversation. Retry the request or review the active provider and model.</p>
                        )}
                        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                          {!flowActive && !failedAnswer && <button type="button" className="bb-action px-3 text-sm font-medium" onClick={startFlow}><MessagesSquare className="size-4" aria-hidden="true" />Continue in Flow</button>}
                          {inference.status === "provider_unavailable" && <button type="button" className="bb-action px-3 text-sm font-medium" onClick={() => void runInference(inference.question)}><RefreshCw className="size-4" aria-hidden="true" />Retry</button>}
                          {inference.status === "provider_unavailable" && onOpenSettings && <button type="button" className="bb-action bb-action--primary px-3 text-sm font-medium" onClick={onOpenSettings}><Settings className="size-4" aria-hidden="true" />Open Settings</button>}
                          {inference.status !== "provider_unavailable" && <button
                            type="button"
                            className="bb-action px-3 text-sm"
                            disabled={inferenceSaving || inference.status === "saved_as_insight" || (!inference.inferenceId && !flowSessionId) || !["answered", "success", "sufficient_evidence", "insufficient_evidence"].includes(inference.status)}
                            onClick={saveInferenceAsInsight}
                          ><Lightbulb className="size-4" aria-hidden="true" />{inferenceSaving ? "Creating..." : inference.status === "saved_as_insight" ? "Insight created" : "Create insight"}</button>}
                          {!failedAnswer && (inference.inferenceId || (flowActive && flowSessionId)) && <span className="ml-auto flex gap-1">
                            <button type="button" className={`bb-icon-button ${askFeedback === "upvoted" ? "!text-success" : ""}`} aria-pressed={askFeedback === "upvoted"} aria-label="Mark answer as useful" title="Mark answer as useful" onClick={() => void recordAskFeedback("upvoted")}><ThumbsUp className="size-4" /></button>
                            <button type="button" className={`bb-icon-button ${askFeedback === "downvoted" ? "!text-danger" : ""}`} aria-pressed={askFeedback === "downvoted"} aria-label="Mark answer as not useful" title="Mark answer as not useful" onClick={() => void recordAskFeedback("downvoted")}><ThumbsDown className="size-4" /></button>
                          </span>}
                          <button type="button" className={`bb-action bb-action--quiet px-2 text-sm ${!failedAnswer && (inference.inferenceId || (flowActive && flowSessionId)) ? "" : "ml-auto"}`} onClick={() => setInference(null)}>{inference.status === "provider_unavailable" ? "Dismiss" : "Clear answer"}</button>
                        </div>
                        {inferenceSaveStatus && <p className="mt-3 text-sm text-muted" role="status">{inferenceSaveStatus}</p>}
                        {askFeedback === "error" && <p className="mt-3 text-sm text-danger" role="alert">Answer feedback could not be recorded.</p>}
                        {["upvoted", "downvoted"].includes(askFeedback) && <p className="mt-3 text-sm text-muted" role="status">Thank you. Feedback recorded for future answers.</p>}
                        {inference.answer.trim() && !failedAnswer && <AskNotePlan key={flowActive && flowTurns.length ? `turn-${flowTurns[flowTurns.length - 1].id}` : `inference-${inference.inferenceId ?? inference.answer}`} answer={inference.answer} question={inference.question} references={inference.references} apiUrl={apiUrl} />}
                        {editorTarget && inference.answer.trim() && !failedAnswer && <AskEditorDiffPlan key={flowActive && flowTurns.length ? `editor-turn-${flowTurns[flowTurns.length - 1].id}` : `editor-inference-${inference.inferenceId ?? inference.answer}`} answer={inference.answer} references={inference.references} editorTarget={editorTarget} />}
                        {(inference.provider || inference.model || inference.status) && (
                          <details className="mt-3 text-xs text-muted">
                            <summary className="cursor-pointer select-none hover:text-foreground">Technical details</summary>
                            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                              <dt>Status</dt><dd className="text-foreground">{inference.status.replaceAll("_", " ")}</dd>
                              {inference.provider && <><dt>Provider</dt><dd className="text-foreground">{inference.provider}</dd></>}
                              {inference.model && <><dt>Model</dt><dd className="break-all text-foreground">{inference.model}</dd></>}
                              {inference.fallbackUsed && <><dt>Fallback</dt><dd className="text-foreground">{inference.fallbackReason?.replaceAll("_", " ") || "primary unavailable"}</dd></>}
                            </dl>
                          </details>
                        )}
                      </article>
                      {!failedAnswer && (inference.references?.length || relatedInferenceNodes.length || inference.evidence?.length) ? (
                        <aside className="bb-ask-sources" aria-label="Sources of the answer">
                          {!inFlowThread && !!inference.references?.length && (
                            <div>
                              <h2 className="mb-2 text-sm font-semibold">Sources</h2>
                              <AskReferenceList references={inference.references} />
                            </div>
                          )}
                          {!!relatedInferenceNodes.length && (
                            <div>
                              <h2 className="mb-2 text-sm font-semibold">In your graph</h2>
                              <div className="flex flex-wrap gap-1.5">
                                {relatedInferenceNodes.map((node) => {
                                  const recordId = graphNodeRecordId(graphData?.nodes.find((item) => item.id === node.id));
                                  return <button key={node.id} type="button" className="bb-chip hover:!text-foreground" disabled={!recordId} onClick={() => {
                                    if (recordId) window.location.href = appPath(`/graph/nodes/${recordId}`);
                                  }}>{node.label}</button>;
                                })}
                              </div>
                            </div>
                          )}
                          {!!inference.evidence?.length && (
                            <details>
                              <summary className="cursor-pointer select-none text-sm font-semibold">Evidence used <span className="font-normal text-muted">{Math.min(6, inference.evidence.length)}</span></summary>
                              <div className="mt-2 space-y-2">
                                {inference.evidence.slice(0, 6).map((item, index) => (
                                  <p key={index} className="border-l-2 border-accent/40 pl-3 text-xs leading-5 text-muted">{formatInferenceEvidence(item)}</p>
                                ))}
                              </div>
                            </details>
                          )}
                        </aside>
                      ) : null}
                    </section>
                  )}

                  {inferLoading && <AskThinking />}

                  {!inferLoading && !editorTarget && !flowActive && inference && (suggestions.length > 0 || (askSuggestions?.topics.length || 0) > 0) && (
                    <section className="bb-rise border-t border-border pt-5" aria-label="Suggested questions">
                      <h2 className="mb-2 text-sm font-semibold text-foreground">Ask next</h2>
                      <div className="flex flex-col">
                        {suggestions.slice(0, 3).map((item) => (
                          <button key={item.id} type="button" className="bb-ask-next" onClick={() => { setQuery(item.prompt); askInputRef.current?.focus(); }}>
                            <CornerDownRight className="size-4 shrink-0 text-muted" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{item.prompt}</span>
                          </button>
                        ))}
                      </div>
                      {(askSuggestions?.topics.length || 0) > 0 && (
                        <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Graph topics">
                          {askSuggestions?.topics.slice(0, 8).map((topic) => (
                            <button key={topic} type="button" className="bb-chip hover:!text-foreground" onClick={() => { setQuery(topic); askInputRef.current?.focus(); }}>{topic}</button>
                          ))}
                        </div>
                      )}
                    </section>
                  )}
                </div>

                <div className="bb-ask-dock">{composer}</div>
              </>
            )}
          </div>
        </div>
        );
      })() : (
      <div className="relative flex-1 overflow-hidden bg-background">
      {error && graphData?.nodes.length ? <div role="alert" className="absolute left-4 right-4 top-4 z-30 rounded-lg border border-warning/30 bg-panel p-3 text-xs text-warning">Graph loading is incomplete. Available nodes are shown. <button className="underline" onClick={reload}>Retry</button></div> : null}
      {error && !graphData?.nodes.length ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-danger" role="alert">{t("graphLoadError")}<button className="bb-action px-4 py-2" onClick={reload}>Retry</button></div>
      ) : graphData ? (
          filtered.nodes.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
              {pipelineDiag.map((d) => (
                <div key={d.code} className="text-xs font-medium text-warning">
                  {d.text}
                </div>
              ))}
              {graphData && graphData.nodes.length > 0 && isFilterHidden(graphData, { filterType, filterStatus, filterProvider, filterConfidence }) && (
                <p className="text-xs text-muted-soft">{t("filterHidden")}</p>
              )}
              <div className="text-sm font-medium text-muted-soft">{t("graphEmpty")}</div>
              <p className="text-xs text-muted-soft">{t("graphEmptyDesc")}</p>
              {apiUrl === "__demo__" && (
                <div className="mt-2 flex gap-2">
                  <a href="https://github.com/imsouza/berrybrain" target="_blank" rel="noreferrer" className="bb-action px-3 py-1.5 text-xs font-medium">GitHub</a>
                  <a href={appPath("/docs")} className="bb-action px-3 py-1.5 text-xs font-medium">Docs</a>
                </div>
              )}
            </div>
          ) : (
          viewMode === "list" ? (
            <GraphListView
              data={filtered}
              selectedId={selectedId}
              onOpen={openNodeDetail}
            />
          ) : (
            <GraphCanvas
              data={filtered}
              onNavigate={(path) => {
                onClose();
                setTimeout(() => onNavigate(path), 100);
              }}
              onSelect={(id) => {
                if (id) prepareNodeDetail(id);
                else setSelectedId(null);
              }}
              onOpen={openNodeDetail}
              selectedId={selectedId}
              highlightedIds={highlightedIds}
              manualInsightScope={apiUrl}
              showFilteredLabels={activeFilterCount > 0}
              zoom={zoom}
              setZoom={setZoom}
              pan={pan}
              setPan={setPan}
              layoutMode={layoutMode}
              cameraRef={graphCameraRef}
            />
          )
          )
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted">{t("loadingGraph")}</div>
        )}

        {viewMode === "visual" && targetFocusNode && selectedNode && (
          <div className=" absolute left-4 top-3 z-20 flex flex-wrap items-center gap-2 rounded-lg bg-panel/95 px-3 py-2 text-xs shadow-lg ring-1 ring-border/40 backdrop-blur" role="status" aria-label="Focused graph node">
            <Focus className="size-3.5 text-accent" />
            <span className="font-semibold text-foreground">Focused node: {selectedNode.label}</span>
            <span className="text-2xs text-muted">{selectedNode.type}</span>
            {graphNodeRecordId(selectedNode) && (
              <button type="button" className="bb-action px-2 py-0.5 text-2xs" onClick={() => openNodeDetail(selectedNode.id)}>
                Open details
              </button>
            )}
            <button type="button" className="text-2xs text-muted hover:text-foreground" onClick={() => { setSelectedId(null); setTargetFocusNode(""); onFocusNodeConsumed?.(); }}>
              Clear focus
            </button>
          </div>
        )}

        {viewMode === "visual" && <div className="absolute bottom-4 right-4 z-10 flex flex-col overflow-hidden rounded-lg border border-border bg-panel" role="group" aria-label="Graph zoom">
          {([
            ["Zoom in", Plus, () => graphCameraRef.current?.zoomBy(1.35)],
            ["Zoom out", Minus, () => graphCameraRef.current?.zoomBy(1 / 1.35)],
            ["Fit graph to screen", Maximize2, () => graphCameraRef.current?.fit()],
          ] as const).map(([label, Icon, action]) => (
            <button key={label} type="button" aria-label={label} title={label} onClick={action}
              className="grid size-9 place-items-center border-b border-border text-muted transition-colors last:border-b-0 hover:bg-surface hover:text-foreground">
              <Icon className="size-4" aria-hidden="true" />
            </button>
          ))}
        </div>}

        {showLegend && (
          <div className="absolute right-4 top-3 z-20 max-h-[calc(100%-1.5rem)] w-72 overflow-y-auto rounded-lg bg-panel/95 p-3 shadow-lg ring-1 ring-border/30 backdrop-blur">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-2xs font-medium text-foreground">{t("legend")}</span>
              <button className="text-2xs text-muted hover:text-foreground" onClick={() => setShowLegend(false)}>X</button>
            </div>
            <div className="space-y-1 text-2xs">
              <div className="mb-1 font-medium text-foreground/80">Shape = ontology type</div>
              {NODE_LEGEND.map(([type, symbol, label]) => (
                <div key={type} className="flex items-center gap-2">
                  <span className={`grid size-4 place-items-center text-[13px] ${type === "note" ? "text-accent" : "text-foreground/70"}`}>{symbol}</span>
                  <span className="text-muted-soft">{label}</span>
                </div>
              ))}
              <div className="my-2 h-px bg-border/40" />
              <div className="mb-1 font-medium text-foreground/80">Color = semantic context</div>
              {Object.values(graphData?.palette || {})
                .filter((color) => color.active ?? Boolean(color.nodeCount))
                .sort((left, right) => (right.nodeCount || 0) - (left.nodeCount || 0))
                .map((color) => (
                <div key={color.colorId} className="flex items-center gap-2">
                  <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: color.lightHex }} />
                  <span className="min-w-0 truncate text-muted-soft" title={`${color.label || color.namespace} · ${color.nodeCount || 0} nodes`}>
                    {color.label || color.namespace} · {color.nodeCount || 0}
                  </span>
                </div>
              ))}
              <div className="text-muted-soft">Halo = selected or highlighted</div>
              <div className="my-2 h-px bg-border/40" />
              <div className="mb-1 font-medium text-foreground/80">Arrow = ontology relationship</div>
              {graphEdgeTypes.map((type) => (
                <div key={type} className="grid grid-cols-[16px_minmax(0,1fr)] items-start gap-2 py-0.5">
                  <span className="inline-block h-0.5 w-4 rounded" style={{ background: edgeColor(type) }} />
                  <span className="min-w-0 text-muted-soft"><strong className="block break-words font-medium text-foreground/75">{type.replaceAll("_", " ")}</strong>{EDGE_ROLES[type] || "Typed ontology relation"}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      )}

    </div>
  );
}

function formatGraphEta(seconds: number) {
  if (seconds < 60) return "under a minute";
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes ? `${hours} hr ${remainingMinutes} min` : `${hours} hr`;
}

function formatGraphEtaRange(p50: number, p95?: number | null) {
  const lower = Math.max(0, p50);
  const upper = Math.max(lower, p95 ?? lower);
  const low = formatGraphEta(lower);
  const high = formatGraphEta(upper);
  if (low === high) return low === "under a minute" ? "Less than a minute left" : `About ${low} left`;
  return `${low[0].toUpperCase()}${low.slice(1)} to ${high} left`;
}
