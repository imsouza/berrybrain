"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { askConfirmation } from "@/components/ui/ask-user";
import { ArrowLeft, FileText, Focus, Home, Quote } from "lucide-react";
import { apiFetch, appPath, useWorkspace } from "@/contexts/workspace-context";
import { humanNodeType, humanOrigin, humanStatus } from "./graph-formatters";

type ConfidenceInterval = {
  score?: number | null;
  lower?: number | null;
  upper?: number | null;
  sampleSize?: number;
  method?: string;
  factors?: string[];
  observations?: { score: number; source: string }[];
  computedAt?: string | null;
};

type NodeConnection = {
  id: number;
  sourceNodeId: number;
  targetNodeId: number;
  type: string;
  label?: string;
  reason?: string;
  confidence?: number | null;
  confidenceInterval?: ConfidenceInterval;
  ontology?: { property?: string };
};

type NodeDetail = {
  id: number;
  type: string;
  label: string;
  title: string;
  summary?: string;
  aiSummary?: string;
  aiContext?: string;
  userNotes?: string;
  source?: string;
  sourceEvidence?: string;
  status?: string;
  createdBy?: string;
  provider?: string;
  model?: string;
  semanticState?: string;
  semanticStatus?: string;
  colorReason?: string;
  confidenceInterval?: ConfidenceInterval;
  ontology?: { class?: string; canonicalLabel?: string };
  feedback?: {
    action: string;
    recordId: number;
    suppresses: boolean;
    scope: string;
  } | null;
  notes?: { id: number; title: string; path: string }[];
  connections?: NodeConnection[];
};

type SemanticAnalysis = {
  state?: string;
  analysis?: {
    meaning_in_context?: string;
    use_in_notes?: string;
    why_it_matters_here?: string;
    supported_findings?: string[];
    inferences?: string[];
    uncertainties?: string[];
  } | null;
  historyCount?: number;
};

const NODE_TYPES = [
  "note", "concept", "entity", "topic", "source", "attachment", "insight",
  "context", "gap", "study_path",
];

export function GraphNodeDetail({ nodeId }: { nodeId: number }) {
  const w = useWorkspace();
  const [node, setNode] = useState<NodeDetail | null>(null);
  const [semanticAnalysis, setSemanticAnalysis] = useState<SemanticAnalysis | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [decisionLoading, setDecisionLoading] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [draft, setDraft] = useState({ type: "concept", label: "", title: "", summary: "", source: "", status: "suggested", userNotes: "" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiFetch(`${w.api}/api/v1/graph/nodes/${nodeId}/summary`);
      if (!response.ok) throw new Error("Node not found or unavailable.");
      const payload = await response.json() as NodeDetail;
      setNode(payload);
      setDraft({
        type: payload.type,
        label: payload.label,
        title: payload.title,
        summary: payload.summary || "",
        source: payload.source || "",
        status: payload.status || "suggested",
        userNotes: payload.userNotes || "",
      });
      const semanticResponse = await apiFetch(`${w.api}/api/v1/graph/nodes/${nodeId}/semantic-analysis`);
      if (semanticResponse.ok) setSemanticAnalysis(await semanticResponse.json() as SemanticAnalysis);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not load node.");
    } finally {
      setLoading(false);
    }
  }, [nodeId, w.api]);

  useEffect(() => { void load(); }, [load]);

  const inbound = useMemo(
    () => (node?.connections || []).filter((edge) => edge.targetNodeId === node?.id),
    [node],
  );
  const outbound = useMemo(
    () => (node?.connections || []).filter((edge) => edge.sourceNodeId === node?.id),
    [node],
  );

  function backToGraph(refreshReason = "") {
    const query = new URLSearchParams({ graph: "open" });
    if (refreshReason) query.set("refresh", refreshReason);
    window.location.replace(appPath(`/brain?${query.toString()}`));
  }

  function focusInGraph() {
    const query = new URLSearchParams({ graph: "open", focusNode: String(nodeId) });
    window.location.assign(appPath(`/brain?${query.toString()}`));
  }

  function editCurrent() {
    if (!node) return;
    if (node.type === "note" && node.notes?.[0]?.path) {
      void w.openNote(node.notes[0].path);
      return;
    }
    setEditing(true);
    setFeedback("");
  }

  async function save() {
    setSaving(true);
    setFeedback("Validating node against its context...");
    try {
      const response = await apiFetch(`${w.api}/api/v1/graph/nodes/${nodeId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = payload.detail;
        const issues = typeof detail === "object" && Array.isArray(detail?.issues)
          ? detail.issues.join(" ")
          : typeof detail === "string" ? detail : "Node edit was rejected.";
        setFeedback(issues);
        return;
      }
      const notesResponse = await apiFetch(`${w.api}/api/v1/graph/nodes/${nodeId}/notes`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notes: draft.userNotes }),
      });
      if (!notesResponse.ok) throw new Error("Node fields were saved, but manual notes could not be saved.");
      setFeedback("Edit accepted. Graph retrieval uses the new state; judge, ontology, confidence, and clusters are recalculating.");
      setEditing(false);
      await load();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Node edit failed.");
    } finally {
      setSaving(false);
    }
  }

  async function retrySemanticAnalysis() {
    setFeedback("Queueing semantic analysis...");
    try {
      const response = await apiFetch(`${w.api}/api/v1/graph/nodes/${nodeId}/semantic-analysis/retry`, { method: "POST" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "Could not queue semantic analysis.");
      setFeedback(`Semantic analysis queued${payload.jobId ? `. Job ${payload.jobId}` : ""}`);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not queue semantic analysis.");
    }
  }

  async function decideInsight(action: "confirm" | "ignore") {
    setDecisionLoading(true);
    setFeedback(action === "confirm" ? "Accepting insight..." : "Rejecting insight...");
    try {
      const response = await apiFetch(`${w.api}/api/v1/graph/nodes/${nodeId}/${action}`, { method: "POST" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "Insight decision failed.");
      setFeedback(action === "confirm" ? "Insight accepted. Graph state is updating." : "Insight rejected. Graph state is updating.");
      if (action === "ignore") {
        backToGraph();
        return;
      }
      await load();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Insight decision failed.");
    } finally {
      setDecisionLoading(false);
    }
  }

  async function deleteNode() {
    if (!node || node.type === "note" || deleting) return;
    if (!await askConfirmation({
      title: `Delete "${node.title || node.label}"?`, text: "Its relationships are deleted too. This cannot be undone.", action: "Delete node", danger: true,
    })) return;
    setDeleting(true);
    setFeedback("Deleting node and scheduling graph recalculation...");
    try {
      const response = await apiFetch(`${w.api}/api/v1/graph/nodes/${nodeId}`, { method: "DELETE" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(typeof payload.detail === "string" ? payload.detail : "Node deletion failed.");
      sessionStorage.setItem("bb_graph_mutation_status", JSON.stringify({
        operation: "node_deleted",
        message: payload.message || "Node deleted. The affected subgraph is being recalculated.",
        jobIds: Object.values(payload.jobs || {}).filter((value) => typeof value === "number"),
        impact: payload.impact || {},
        createdAt: Date.now(),
      }));
      backToGraph("node-deleted");
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Node deletion failed.");
      setDeleting(false);
    }
  }

  if (loading) return (
    <main className="min-h-0 flex-1 overflow-y-auto px-5 py-8 sm:px-8" aria-busy="true">
      <div className="mx-auto max-w-7xl space-y-4">
        <span className="sr-only">Loading node...</span>
        <div className="bb-skeleton h-8 w-80 max-w-full" />
        <div className="bb-skeleton h-24 w-full max-w-3xl" />
        <div className="bb-skeleton h-40 w-full max-w-3xl" />
      </div>
    </main>
  );
  if (!node) return <main className="min-h-0 flex-1 overflow-y-auto p-6 text-sm text-danger">{feedback || "Node unavailable."}</main>;

  const evidence = evidenceItems(node.sourceEvidence);
  const confidence: ConfidenceInterval | undefined = ["concept", "entity", "topic", "context", "insight", "gap", "study_path"].includes(node.type)
    ? node.confidenceInterval
    : { method: "not_applicable" };
  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-background">
      <header className="border-b border-border/60 px-5 py-5 sm:px-8">
        <div className="mx-auto max-w-7xl">
          <nav className="mb-5 flex flex-wrap items-center gap-2" aria-label="Node navigation">
            <button type="button" className="bb-action h-9 gap-2 px-3 text-sm" onClick={() => backToGraph()}><ArrowLeft className="size-4" aria-hidden="true" />Back to Graph</button>
            <button type="button" className="bb-action bb-action--quiet h-9 gap-2 px-3 text-sm" onClick={focusInGraph}><Focus className="size-4" aria-hidden="true" />Focus in Graph</button>
            <button type="button" className="bb-action bb-action--quiet h-9 gap-2 px-3 text-sm" onClick={() => { window.location.href = appPath("/brain"); }}><Home className="size-4" aria-hidden="true" />Back to Home</button>
          </nav>
          <div className="flex flex-col items-start justify-between gap-5 sm:flex-row">
          <div className="min-w-0">
            <span className="bb-chip !text-accent">{humanNodeType(node.type)}</span>
            <h1 className="mt-3 break-words text-[1.875rem] font-semibold leading-tight tracking-[-0.02em] text-foreground">{node.title || node.label}</h1>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <span className="flex items-center gap-1.5"><span className="bb-dot" style={{ color: node.status === "confirmed" ? "var(--color-success)" : node.status === "ignored" ? "var(--color-muted-soft)" : "var(--color-warning)" }} aria-hidden="true" />{humanStatus(node.status)}</span>
              <span>Made by {humanOrigin(node.createdBy).toLowerCase()}</span>
              <span>Analysis {sentence(node.semanticState || "pending").toLowerCase()}</span>
            </div>
          </div>
          <div className="flex w-full shrink-0 flex-wrap gap-2 sm:w-auto sm:justify-end">
            {node.type === "insight" && node.status === "suggested" && <>
              <button className="bb-action bb-action--primary h-9 px-4 text-sm font-semibold" disabled={decisionLoading} onClick={() => decideInsight("confirm")}>Accept insight</button>
              <button className="bb-action h-9 px-4 text-sm" disabled={decisionLoading} onClick={() => decideInsight("ignore")}>Reject insight</button>
            </>}
            <button className="bb-action bb-action--primary h-9 px-4 text-sm font-semibold" onClick={editCurrent}>
              {node.type === "note" ? "Edit note" : "Edit node"}
            </button>
            {node.type !== "note" && <button type="button" className="bb-action bb-action--danger h-9 px-4 text-sm" disabled={deleting} onClick={deleteNode}>{deleting ? "Deleting..." : "Delete node"}</button>}
          </div>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl gap-10 px-5 py-8 sm:px-8 lg:grid-cols-[minmax(0,1.4fr)_minmax(320px,0.6fr)]">
        <div className="space-y-8">
          {editing ? (
            <section className="border-b border-border/60 pb-8">
              <h2 className="mb-4 text-sm font-semibold text-foreground">Edit node</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Type"><select value={draft.type} onChange={(e) => setDraft((v) => ({ ...v, type: e.target.value }))}>{NODE_TYPES.map((type) => <option key={type} value={type}>{humanNodeType(type)}</option>)}</select></Field>
                <Field label="Status"><select value={draft.status} onChange={(e) => setDraft((v) => ({ ...v, status: e.target.value }))}><option value="suggested">Suggested</option><option value="confirmed">Confirmed</option><option value="ignored">Ignored</option></select></Field>
                <Field label="Label"><input value={draft.label} onChange={(e) => setDraft((v) => ({ ...v, label: e.target.value }))} /></Field>
                <Field label="Title"><input value={draft.title} onChange={(e) => setDraft((v) => ({ ...v, title: e.target.value }))} /></Field>
                <Field label="Source"><input value={draft.source} onChange={(e) => setDraft((v) => ({ ...v, source: e.target.value }))} /></Field>
              </div>
              <Field label="Summary" wide><textarea rows={7} value={draft.summary} onChange={(e) => setDraft((v) => ({ ...v, summary: e.target.value }))} /></Field>
              <Field label="Manual notes" wide><textarea rows={4} value={draft.userNotes} onChange={(e) => setDraft((v) => ({ ...v, userNotes: e.target.value }))} /></Field>
              <div className="mt-4 flex gap-2"><button className="bb-action bb-action--primary px-4 py-2 text-xs" disabled={saving} onClick={save}>{saving ? "Validating..." : "Save"}</button><button className="bb-action px-4 py-2 text-xs" onClick={() => setEditing(false)}>Cancel</button></div>
            </section>
          ) : (
            <section><h2 className="mb-3 text-[0.9375rem] font-semibold text-foreground">Meaning in context</h2><p className="whitespace-pre-wrap text-sm leading-7 text-foreground/85">{node.aiSummary || node.summary || "Summary not generated."}</p>{node.aiContext && <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-muted">{node.aiContext}</p>}</section>
          )}

          <section className="border-t border-border/60 pt-7">
            <h2 className="mb-3 text-[0.9375rem] font-semibold text-foreground">Evidence and provenance</h2>
            {evidence.length ? (
              <ul className="space-y-2">
                {evidence.map((item, index) => (
                  <li key={`${index}-${item}`} className="flex items-start gap-3 rounded-[var(--radius-control)] bg-surface px-3.5 py-2.5 text-sm leading-6 text-foreground/85">
                    {/\.md$/i.test(item) ? <FileText className="mt-1 size-4 shrink-0 text-muted" aria-hidden="true" /> : <Quote className="mt-1 size-4 shrink-0 text-muted" aria-hidden="true" />}
                    <span className="min-w-0 break-words">{/\.md$/i.test(item) ? <span className="font-mono text-[0.8125rem]">{item}</span> : item}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">No source evidence recorded.</p>}
            <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <div className="flex gap-1.5"><dt className="text-muted">Source</dt><dd className="text-foreground">{sentence(node.source || "system")}</dd></div>
              <div className="flex gap-1.5"><dt className="text-muted">Provider</dt><dd className="text-foreground">{sentence(node.provider || "local")}</dd></div>
              <div className="flex gap-1.5"><dt className="text-muted">Model</dt><dd className="text-foreground">{node.model || "Not recorded"}</dd></div>
            </dl>
          </section>

          {semanticAnalysis?.analysis && <section className="border-t border-border/60 pt-7"><h2 className="mb-3 text-[0.9375rem] font-semibold text-foreground">Semantic analysis</h2><div className="space-y-4 text-sm leading-7 text-foreground/85">{semanticAnalysis.analysis.meaning_in_context && <p>{semanticAnalysis.analysis.meaning_in_context}</p>}{semanticAnalysis.analysis.use_in_notes && <p>{semanticAnalysis.analysis.use_in_notes}</p>}{semanticAnalysis.analysis.why_it_matters_here && <p>{semanticAnalysis.analysis.why_it_matters_here}</p>}</div></section>}

          <RelationshipSection title="Outgoing relationships" items={outbound} />
          <RelationshipSection title="Incoming relationships" items={inbound} />
        </div>

        <aside className="space-y-6 border-t border-border/60 pt-6 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
          {confidence?.method !== "not_applicable" && <section><h2 className="mb-3 text-sm font-semibold text-foreground">Evidence support</h2>{confidence?.method === "empirical-bernstein-bounded-signals-v1" ? <p className="text-xs text-muted">Legacy interval midpoint. Recalculate from recorded observations before interpreting this value.</p> : confidence?.sampleSize && typeof confidence.score === "number" ? <><div className="text-2xl font-semibold text-foreground">{Math.round(confidence.score * 100)}%</div><p className="mt-1 text-xs text-muted">Mean of recorded signals, not probability of truth.</p>{confidence.lower != null && confidence.upper != null && <div className="mt-1 text-xs text-muted">Descriptive uncertainty: {Math.round(confidence.lower * 100)}%–{Math.round(confidence.upper * 100)}%. Coverage is not calibrated.</div>}<div className="mt-2 text-xs text-muted">{confidence.method} · {confidence.sampleSize} signals</div>{confidence.observations?.map(signal => <div key={signal.source} className="mt-1 break-words text-xs text-muted">{signal.source}: {Math.round(signal.score * 100)}%</div>)}</> : <p className="text-xs text-muted">No scored evaluation available. This does not mean a job is queued. Check Analysis state below.</p>}</section>}
          <section className="border-t border-border/60 pt-5"><h2 className="mb-3 text-sm font-semibold text-foreground">Ontology</h2><dl className="space-y-2 text-xs"><Row label="Class" value={node.ontology?.class || "Unmapped"} /><Row label="Canonical label" value={node.ontology?.canonicalLabel || node.label} /><Row label="Semantic status" value={node.semanticStatus || "active"} /><Row label="Cluster" value={node.colorReason || "Pending recalculation"} /></dl></section>
          {node.feedback && <section className="border-t border-border/60 pt-5"><h2 className="mb-3 text-sm font-semibold text-foreground">Adaptive feedback</h2><dl className="space-y-2 text-xs"><Row label="Decision" value={humanStatus(node.feedback.action)} /><Row label="Scope" value="Matching source context" /><Row label="Policy record" value={`#${node.feedback.recordId}`} /></dl></section>}
          <section className="border-t border-border/60 pt-5"><h2 className="mb-3 text-sm font-semibold text-foreground">Analysis state</h2><p className="text-sm text-foreground">{sentence(semanticAnalysis?.state || node.semanticState || "pending")}</p>{["failed", "stale", "not_configured", "needs_review"].includes(semanticAnalysis?.state || node.semanticState || "") && <><p className="mt-2 text-xs leading-5 text-muted">{semanticAnalysis?.state === "failed" ? "The last analysis failed." : "Semantic analysis requires attention."}</p><button className="bb-action mt-3 px-3 py-1.5 text-xs" onClick={retrySemanticAnalysis}>Retry analysis</button></>}</section>
          {feedback && <p className="border-t border-border/60 pt-5 text-xs leading-5 text-muted">{feedback}</p>}
        </aside>
      </div>
    </main>
  );
}

function Field({ label, children, wide = false }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <label className={`${wide ? "mt-4" : ""} block text-xs font-medium text-muted`}>
      {label}
      <div className="mt-1 [&_input]:w-full [&_input]:rounded-md [&_input]:border [&_input]:border-border [&_input]:bg-surface [&_input]:px-3 [&_input]:py-2 [&_input]:text-foreground [&_select]:w-full [&_select]:rounded-md [&_select]:border [&_select]:border-border [&_select]:bg-surface [&_select]:px-3 [&_select]:py-2 [&_select]:text-foreground [&_textarea]:w-full [&_textarea]:rounded-md [&_textarea]:border [&_textarea]:border-border [&_textarea]:bg-surface [&_textarea]:px-3 [&_textarea]:py-2 [&_textarea]:text-foreground">
        {children}
      </div>
    </label>
  );
}

function RelationshipSection({ title, items }: { title: string; items: NodeConnection[] }) {
  return (
    <section className="border-t border-border/60 pt-7">
      <h2 className="mb-3 flex items-baseline gap-2 text-[0.9375rem] font-semibold text-foreground">{title}{items.length > 0 && <span className="text-sm font-normal tabular-nums text-muted">{items.length}</span>}</h2>
      {items.length ? (
        <ul className="divide-y divide-border/60">
          {items.map((edge) => (
            <li key={edge.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="bb-chip">{sentence(edge.type)}</span>
                {edge.ontology?.property && <span className="font-mono text-xs text-muted">{edge.ontology.property}</span>}
                {edge.confidenceInterval?.lower != null && <span className="ml-auto text-xs tabular-nums text-muted">at least {Math.round(edge.confidenceInterval.lower * 100)}%</span>}
              </div>
              <p className="mt-1.5 text-sm leading-6 text-foreground/85">{edge.reason || edge.label || "No relationship reason recorded."}</p>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">No accepted relationships in this direction yet. Suggested ones show in the graph until they are accepted.</p>}
    </section>
  );
}

/** "semantic_relation" → "Semantic relation". */
function sentence(value: string) {
  const text = value.replace(/[_-]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** The evidence is kept as a JSON list of note paths, titles or snippets; older nodes keep plain text. */
function evidenceItems(value?: string): string[] {
  const text = (value || "").trim();
  if (!text) return [];
  if (text.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) {
        const items = parsed.map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object") {
            const record = item as Record<string, unknown>;
            return String(record.title ?? record.snippet ?? record.reason ?? record.path ?? JSON.stringify(item));
          }
          return String(item);
        });
        return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
      }
    } catch { /* Not a list: shown as it is. */ }
  }
  return [text];
}

function Row({ label, value }: { label: string; value: string }) {
  return <div className="flex items-start justify-between gap-3"><dt className="text-muted">{label}</dt><dd className="break-words text-right text-foreground">{value}</dd></div>;
}
