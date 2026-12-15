"use client";

import { serverDate, serverTime } from "@/lib/dates";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock3,
  FileText,
  RefreshCw,
  Wrench,
} from "lucide-react";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { AgentsAtWork } from "@/components/agents/agents-at-work";
import { summaryText, useAgents } from "@/components/agents/agents-store";
import { CountUp } from "@/components/ui/count-up";
import { appPath, getApiUrl } from "@/contexts/workspace-context";
import { locale, t, tf } from "@/i18n";
import { jobLabel } from "@/lib/job-labels";
import { readResource } from "@/lib/read-resource";

type ActivityKind = "log" | "completed" | "failed" | "running" | "pending";
type ActivityFilter = ActivityKind | "all";

type ActivityItem = {
  id: string;
  when: string | null;
  whenTs: number;
  human: string;
  technical: string;
  kind: ActivityKind;
  noteRef?: string;
  detail?: string;
};

type Job = {
  id: number;
  type: string;
  status: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  error_message?: string;
  automaticRecovery?: { count?: number; scheduledAt?: string };
  created_at?: string;
  completed_at?: string;
  started_at?: string;
};

type Log = {
  id: number;
  action_type: string;
  target_type: string;
  target_id: string;
  description: string;
  created_at: string;
};

type ActivitySummary = {
  completed: number;
  failed: number;
  running: number;
  pending: number;
};

type ActivitySnapshot = {
  activity: ActivityItem[];
  summary: ActivitySummary;
  updatedAt: number;
};

const EMPTY_SUMMARY: ActivitySummary = { completed: 0, failed: 0, running: 0, pending: 0 };
const activityCache = new Map<string, ActivitySnapshot>();

const JOB_LABELS: Record<string, string> = {
  PARSE_NOTE: "Note analysis",
  CLASSIFY_NOTE: "Classification",
  ASSIMILATE_NOTE: "Assimilation",
  GENERATE_EMBEDDING: "Embedding generation",
  FIND_CONNECTIONS: "Connection search",
  GENERATE_INSIGHTS: "Insight generation",
  EXPAND_KNOWLEDGE_GRAPH: "Graph expansion",
  GENERATE_NOTE_TITLE: "Automatic title",
  GENERATE_GRAPH_INSIGHTS: "Graph insights",
  UPDATE_GRAPH_STATS: "Graph stats",
  JUDGE_ARTIFACT: "Artifact quality evaluation",
  GENERATE_INFERRED_CONNECTIONS: "Inferred connections",
  ENRICH_GRAPH_NODE: "Graph node enrichment",
  EXTRACT_CONTEXT: "Context extraction",
  CONSOLIDATE_CONCEPTS: "Concept consolidation",
  GENERATE_AGENDA: "Agenda generation",
  AGGREGATE_CONCEPTS: "Concept aggregation",
  CREATE_NOTE_FROM_INSIGHT: "Note created from insight",
};

function parseJobPayload(payload: unknown): { note_path?: string } {
  if (typeof payload === "string") {
    try {
      const parsed = JSON.parse(payload) as unknown;
      return typeof parsed === "object" && parsed !== null
        ? parsed as { note_path?: string }
        : {};
    } catch {
      return {};
    }
  }
  return typeof payload === "object" && payload !== null
    ? payload as { note_path?: string }
    : {};
}

function humanizeJob(job: Job): { human: string; noteRef?: string; detail?: string } {
  const { note_path: notePath } = parseJobPayload(job.payload);
  const noteName = (notePath || "").split("/").pop()?.replace(/\.md$/, "") || "";
  const label = JOB_LABELS[job.type] || jobLabel(job.type);
  const forNote = noteName ? tf("act_forNote", { name: noteName }) : "";

  if (job.status === "completed") {
    if (job.type === "ASSIMILATE_NOTE") return { human: t("act_assimilated") + forNote, noteRef: notePath };
    if (job.type === "GENERATE_NOTE_TITLE") return { human: t("act_titleGenerated") + forNote, noteRef: notePath };
    if (job.type === "GENERATE_EMBEDDING") return { human: t("act_embeddingCreated") + forNote, noteRef: notePath };
    if (job.type === "FIND_CONNECTIONS") return { human: t("act_connectionsAnalyzed") + forNote, noteRef: notePath };
    if (job.type === "GENERATE_INSIGHTS") return { human: t("act_insightsGenerated") };
    if (job.type === "GENERATE_GRAPH_INSIGHTS") return { human: t("act_graphInsightsGenerated") };
    if (job.type === "EXPAND_KNOWLEDGE_GRAPH") return { human: t("act_graphExpanded") };
    if (job.type === "UPDATE_GRAPH_STATS") return { human: t("act_graphStatsUpdated") };
    if (job.type === "EXTRACT_CONTEXT") return { human: t("act_contextExtracted") + forNote, noteRef: notePath };
    if (job.type === "CONSOLIDATE_CONCEPTS") return { human: t("act_conceptsConsolidated") + forNote };
    if (job.type === "CLASSIFY_NOTE") return { human: t("act_noteClassified") + forNote, noteRef: notePath };
    if (job.type === "PARSE_NOTE") return { human: t("act_noteParsed") + forNote, noteRef: notePath };
    if (job.type === "AGGREGATE_CONCEPTS") return { human: t("act_conceptsAggregated") };
    return { human: `${label}${forNote}: done`, noteRef: notePath };
  }
  if (job.status === "failed" || job.status === "dead_letter") {
    return { human: `${t("act_failedAt")}${label}${forNote}`, noteRef: notePath, detail: job.error_message };
  }
  if (job.status === "running") return { human: `${label}${t("act_runningAt")}${forNote}`, noteRef: notePath };
  return { human: `${label}${t("act_queued")}`, noteRef: notePath };
}

function humanizeLog(log: Log): string {
  const description = log.description || "";
  for (const [key, label] of Object.entries(JOB_LABELS)) {
    if (description.includes(key)) return label;
  }
  return description || log.action_type;
}

function timestamp(value?: string): number {
  const parsed = serverTime(value);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function buildSnapshot(jobs: Job[], logs: Log[]): ActivitySnapshot {
  const activity: ActivityItem[] = [];
  const summary = { ...EMPTY_SUMMARY };

  for (const job of jobs) {
    const humanized = humanizeJob(job);
    const kind: ActivityKind = job.status === "completed"
      ? "completed"
      : ["failed", "dead_letter"].includes(job.status)
        ? "failed"
        : job.status === "running"
          ? "running"
          : "pending";
    summary[kind] += 1;
    const when = job.completed_at || job.started_at || job.created_at || null;
    activity.push({
      id: `job-${job.id}`,
      when,
      whenTs: timestamp(when || undefined),
      human: humanized.human,
      technical: `${job.type} · job #${job.id} · ${job.attempts || 1}/${job.max_attempts || 3} attempts${job.automaticRecovery?.count ? ` · automatic recovery ${job.automaticRecovery.count}/3` : ""}${job.error_message ? ` · ${job.error_message.slice(0, 150)}` : ""}`,
      kind,
      noteRef: humanized.noteRef,
      detail: humanized.detail,
    });
  }

  for (const log of logs) {
    activity.push({
      id: `log-${log.id}`,
      when: log.created_at || null,
      whenTs: timestamp(log.created_at),
      human: humanizeLog(log),
      technical: `${log.action_type} · ${log.target_type}:${log.target_id}${log.description ? ` · ${log.description.slice(0, 120)}` : ""}`,
      kind: "log",
    });
  }

  activity.sort((left, right) => right.whenTs - left.whenTs);
  return { activity, summary, updatedAt: Date.now() };
}

export default function ActivityPage() {
  const api = getApiUrl();
  const router = useRouter();
  const initial = activityCache.get(api);
  const [activity, setActivity] = useState<ActivityItem[]>(() => initial?.activity || []);
  const [summary, setSummary] = useState<ActivitySummary>(() => initial?.summary || EMPTY_SUMMARY);
  const [loading, setLoading] = useState(() => !initial);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<number | null>(() => initial?.updatedAt || null);
  const [technicalMode, setTechnicalMode] = useState(false);
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const requestRef = useRef(0);

  const loadActivity = useCallback(async () => {
    const requestId = ++requestRef.current;
    const hasCachedData = activityCache.has(api);
    setError("");
    if (hasCachedData) setRefreshing(true);
    else setLoading(true);

    const request = (async () => {
      try {
        const jobFilter = ["failed", "pending", "running", "completed"].includes(filter) ? `&status=${filter}&include_dead_letter=true` : "";
        const [logsResult, jobsResult] = await Promise.allSettled([
          readResource(`${api}/api/v1/automation-logs?limit=100&compact=true`),
          readResource(`${api}/api/v1/jobs?limit=100&include_counts=true${jobFilter}`),
        ]);
        if (requestId !== requestRef.current) return;
        if (logsResult.status === "rejected" && jobsResult.status === "rejected") throw new Error("Activity could not be loaded. Retry when the server is available.");
        const logsPayload = logsResult.status === "fulfilled" ? logsResult.value : {};
        const jobsPayload = jobsResult.status === "fulfilled" ? jobsResult.value : {};
        const snapshot = buildSnapshot(
          (jobsPayload.jobs || []) as Job[],
          (logsPayload.logs || []) as Log[],
        );
        if (jobsPayload.counts) snapshot.summary = {
          completed: jobsPayload.counts.completed || 0, failed: jobsPayload.counts.failed || 0,
          pending: jobsPayload.counts.pending || 0,
          running: (jobsPayload.counts.running || 0) + (jobsPayload.counts.cancel_requested || 0),
        };
        if (logsResult.status === "rejected" || jobsResult.status === "rejected") setError("Some activity sources are unavailable. Available records are shown.");
        if (filter === "all") activityCache.set(api, snapshot);
        setActivity(snapshot.activity);
        setSummary(snapshot.summary);
        setUpdatedAt(snapshot.updatedAt);
      } catch (caught) {
        if (requestId === requestRef.current) setError(caught instanceof Error ? caught.message : "Activity could not be loaded.");
      } finally {
        if (requestId === requestRef.current) { setLoading(false); setRefreshing(false); }
      }
    })();
    await request;
  }, [api, filter]);

  useEffect(() => {
    void loadActivity();
    const interval = window.setInterval(() => { if (!document.hidden) void loadActivity(); }, 30_000);
    return () => { requestRef.current += 1; window.clearInterval(interval); };
  }, [api, loadActivity]);

  const { snapshot: agentsSnapshot } = useAgents(api);
  const agentByJob = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agentsSnapshot?.agents ?? []) for (const job of agent.jobs) map.set(`job-${job.id}`, agent.id);
    return map;
  }, [agentsSnapshot]);

  const filtered = useMemo(
    () => filter === "all" ? activity : activity.filter((item) => item.kind === filter),
    [activity, filter],
  );

  if (loading) return <ActivitySkeleton />;

  return (
    <div className="flex-1 overflow-y-auto bg-background">
      <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-8 lg:py-10">
        <header className="bb-rise flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm text-muted"><Activity className="size-4 text-accent" aria-hidden="true" />Knowledge processing</p>
            <h1 className="mt-1 text-[2rem] font-semibold leading-tight tracking-[-0.02em] text-foreground">{t("activityTitle")}</h1>
            <p className="mt-2 max-w-2xl text-[0.9375rem] leading-6 text-muted">{t("activityDesc")}</p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="text-sm text-muted" aria-live="polite">
              {updatedAt ? `Updated ${new Date(updatedAt).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}` : "Not updated"}
            </span>
            <button type="button" className="bb-action h-9 gap-2 px-3 text-sm" onClick={() => void loadActivity()} disabled={refreshing}>
              <RefreshCw className={`size-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
              {refreshing ? "Refreshing" : "Refresh"}
            </button>
          </div>
        </header>

        <AgentsNow api={api} onOpenLive={() => router.push(appPath("/brain?monitor=live") as Route)} />

        <section className="bb-stagger mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Activity overview">
          <Metric label={t("completedLabel")} value={summary.completed} kind="completed" />
          <Metric label={t("runningLabel")} value={summary.running} kind="running" />
          <Metric label={t("pendingLabel")} value={summary.pending} kind="pending" />
          <Metric label={t("failedLabel")} value={summary.failed} kind="failed" />
        </section>

        <div className="sticky top-0 z-10 -mx-1 mt-6 flex flex-col gap-3 bg-background/95 px-1 py-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="bb-segmented max-w-full overflow-x-auto" role="group" aria-label="Activity filter">
            {(["all", "completed", "running", "pending", "failed", "log"] as const).map((value) => (
              <button
                type="button"
                key={value}
                onClick={() => setFilter(value)}
                aria-pressed={filter === value}
              >
                {filterLabel(value)}
              </button>
            ))}
          </div>
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-sm text-muted">
            <input type="checkbox" className="peer sr-only" checked={technicalMode} onChange={(event) => setTechnicalMode(event.target.checked)} />
            <span className="relative h-5 w-9 rounded-full border border-border bg-surface transition peer-checked:border-accent peer-checked:bg-accent-soft peer-focus-visible:outline peer-focus-visible:outline-3 peer-focus-visible:outline-accent/30 after:absolute after:left-0.5 after:top-0.5 after:size-3.5 after:rounded-full after:bg-muted after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-accent" aria-hidden="true" />
            <Wrench className="size-4" aria-hidden="true" />Technical details
          </label>
        </div>

        {error && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
            <span className="flex-1">{error}</span>
            <button type="button" className="bb-action h-8 px-3 text-sm" onClick={() => void loadActivity()}>Retry</button>
          </div>
        )}

        {filtered.length === 0 ? (
          <section className="flex flex-col items-center py-16 text-center" aria-label="Empty activity">
            <AgentSprite agent="reader" state="idle" />
            <h2 className="mt-4 text-[0.9375rem] font-semibold text-foreground">{filter === "all" ? t("noActivity") : `Nothing ${filterLabel(filter).toLowerCase()} right now.`}</h2>
            <p className="mt-1 text-sm text-muted">{filter === "all" ? t("writeNotesActivity") : "Other kinds of activity are under All."}</p>
          </section>
        ) : (
          <div aria-label="Activity stream" role="region">
            {byDay(filtered).map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h2 className="pb-1 pt-5 text-sm font-semibold text-foreground">{group.label}</h2>
                <ol className="bb-timeline">
                  {group.items.map((item) => {
                    const meta = activityMeta(item.kind);
                    const Icon = meta.Icon;
                    const agent = item.kind === "running" ? agentByJob.get(item.id) : undefined;
                    return (
                      <li key={item.id} data-kind={item.kind}>
                        <span className="bb-timeline__mark" data-kind={item.kind} data-agent={agent ? "" : undefined} aria-hidden="true">
                          {agent ? <AgentSprite agent={agent} state="working" compact /> : <Icon className="size-4" />}
                        </span>
                        <div className="min-w-0 pt-1.5">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <h3 className="text-sm font-medium text-foreground">{item.human}</h3>
                            <span className="flex items-center gap-1.5 text-xs text-muted"><span className="bb-dot" style={{ color: meta.tone }} />{meta.label}</span>
                          </div>
                          {item.noteRef && (
                            <button type="button" className="mt-1 inline-flex max-w-full items-center gap-1.5 text-sm text-accent hover:text-accent-hover hover:underline" onClick={() => router.push(appPath(`/brain?note=${encodeURIComponent(item.noteRef || "")}`) as Route)}>
                              <FileText className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate">Open source note</span>
                            </button>
                          )}
                          {technicalMode && <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-[var(--radius-control)] bg-surface px-3 py-2 font-mono text-xs leading-5 text-muted">{item.technical}</pre>}
                          {!technicalMode && item.kind === "failed" && item.detail && <p className="mt-1 line-clamp-2 text-sm leading-5 text-danger">{item.detail}</p>}
                        </div>
                        <time className="pt-2 text-xs tabular-nums text-muted" dateTime={item.when || undefined}>{formatActivityTime(item.when)}</time>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The agents at work now, above the history of what they did. */
function AgentsNow({ api, onOpenLive }: { api: string; onOpenLive: () => void }) {
  const { snapshot } = useAgents(api);
  if (!snapshot) return null;
  const working = snapshot.agents.filter((agent) => agent.state === "working");
  return (
    <section className="bb-card bb-rise mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" aria-label="Agents now">
      {working.length
        ? <AgentsAtWork apiUrl={api} limit={8} />
        : <AgentSprite agent="reader" state="idle" compact className="!h-9 !w-7" />}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground">{summaryText(snapshot.worker.online, snapshot.working, snapshot.queued)}</p>
        <p className="text-xs text-muted">{working.length ? working.map((agent) => agent.name).join(", ") : "Click a berry anywhere to see what it does."}</p>
      </div>
      <button type="button" className="bb-action h-9 gap-1.5 px-3 text-sm" onClick={onOpenLive}>Live view<span aria-hidden="true">→</span></button>
    </section>
  );
}

/** Groups the stream by day: today, yesterday, then the date. */
function byDay(items: ActivityItem[]) {
  const groups: { label: string; items: ActivityItem[] }[] = [];
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  for (const item of items) {
    const date = serverDate(item.when || undefined);
    const label = !date || Number.isNaN(date.getTime())
      ? "Earlier"
      : date.toDateString() === today.toDateString()
        ? "Today"
        : date.toDateString() === yesterday.toDateString()
          ? "Yesterday"
          : date.toLocaleDateString(locale(), { weekday: "long", month: "long", day: "numeric" });
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

function ActivitySkeleton() {
  return (
    <div className="flex-1 overflow-y-auto bg-background" aria-busy="true" aria-label="Loading activity">
      <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-8 lg:py-10">
        <div className="bb-skeleton h-4 w-40" />
        <div className="bb-skeleton mt-3 h-9 w-72" />
        <div className="bb-skeleton mt-3 h-4 w-full max-w-xl" />
        <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((item) => <div key={item} className="bb-skeleton h-24" />)}</div>
        <div className="mt-8 space-y-3">{[0, 1, 2, 3, 4].map((item) => <div key={item} className="bb-skeleton h-14" />)}</div>
      </div>
    </div>
  );
}

function Metric({ label, value, kind }: { label: string; value: number; kind: Exclude<ActivityKind, "log"> }) {
  const meta = activityMeta(kind);
  return (
    <article className="bb-subcard px-4 py-4">
      <span className="flex items-center gap-2 text-sm text-muted"><span className={`bb-dot ${kind === "running" && value > 0 ? "bb-dot--live" : ""}`} style={{ color: meta.tone }} aria-hidden="true" />{label}</span>
      <strong className="mt-1 block text-[1.75rem] font-semibold leading-tight tabular-nums tracking-tight text-foreground"><CountUp value={value} /></strong>
    </article>
  );
}

function activityMeta(kind: ActivityKind) {
  if (kind === "completed") return { label: "Completed", Icon: CheckCircle2, tone: "var(--color-success)" };
  if (kind === "running") return { label: "Running", Icon: RefreshCw, tone: "var(--color-accent)" };
  if (kind === "pending") return { label: "Pending", Icon: Clock3, tone: "var(--color-muted-soft)" };
  if (kind === "failed") return { label: "Failed", Icon: AlertCircle, tone: "var(--color-danger)" };
  return { label: "System", Icon: Activity, tone: "var(--color-muted-soft)" };
}

function filterLabel(filter: ActivityFilter): string {
  if (filter === "all") return t("allFilter");
  if (filter === "completed") return t("completedLabel");
  if (filter === "running") return t("runningLabel");
  if (filter === "pending") return t("pendingLabel");
  if (filter === "failed") return t("failedLabel");
  return "System";
}

function formatActivityTime(value: string | null): string {
  if (!value) return "";
  const date = serverDate(value) || new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
