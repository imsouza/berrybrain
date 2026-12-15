"use client";

import { AgentSprite } from "@/components/agents/agent-sprite";
import { clockTime, serverDate, serverTime, timeAgo } from "@/lib/dates";
import { useCallback, useEffect, useRef, useState } from "react";
import { readResource } from "@/lib/read-resource";
import { LiveAgents } from "@/components/agents/live-agents";
import { AgentLanes } from "@/components/agents/agent-lanes";
import { Dialog } from "@/components/ui/dialog";
import { AIUsagePanel } from "@/components/ai-usage";
import { apiFetch, type MonitorTab } from "@/contexts/workspace-context";
import { jobLabel } from "@/lib/job-labels";
import { Activity, BarChart3, Bot, Gauge, GitBranch, HeartPulse, ListChecks, RotateCcw, ScrollText } from "lucide-react";

type LogEntry = {
  id: number;
  action_type: string;
  target_type: string;
  target_id: string;
  description: string;
  created_at: string;
};

type WorkerInfo = {
  status: string;
  last_heartbeat_at: string;
  jobs_processed: number;
  errors: number;
  active_provider_mode: string;
  active_provider_id: string;
  active_provider_healthy: boolean;
  capability_health: Record<string, string>;
} | null;

type Props = {
  open: boolean;
  apiUrl: string;
  initialTab?: MonitorTab;
  onOpenNote?: (path: string) => void;
  onClose: () => void;
};

type JudgeStatus = {
  mode: string;
  status: "deterministic" | "shadow" | "enforcing" | "committee" | "NOT_CALIBRATED";
};

type ActiveAIConfig = {
  provider?: "cloud" | "local";
  cloud_provider?: string;
  cloud_model?: string;
  ollama_model?: string;
};

export function ObservabilityPanel({ open, apiUrl, initialTab = "live", onOpenNote, onClose }: Props) {
  const [tab, setTab] = useState<MonitorTab>(initialTab);
  const [jobs, setJobs] = useState<any[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [worker, setWorker] = useState<WorkerInfo>(null);
  const [stats, setStats] = useState<any>(null);
  const [jobHealth, setJobHealth] = useState<any>(null);
  const [maturity, setMaturity] = useState<any>(null);
  const [judgeStatus, setJudgeStatus] = useState<JudgeStatus | null>(null);
  const [aiConfig, setAIConfig] = useState<ActiveAIConfig | null>(null);
  const [filter, setFilter] = useState("");
  const [retryingJobId, setRetryingJobId] = useState<number | null>(null);
  const [cancellingJobId, setCancellingJobId] = useState<number | null>(null);
  const [jobActionStatus, setJobActionStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [totals, setTotals] = useState<Record<string, number>>({});
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const generation = useRef(0);
  const browsingHistory = useRef(false);

  const loadData = useCallback(async (cursor?: number) => {
    // These two views read their own data.
    if (apiUrl === "__demo__" || tab === "agents" || tab === "usage" || tab === "live") return;
    browsingHistory.current = Boolean(cursor);
    const request = ++generation.current;
    setLoading(true);
    setLoadError("");
    const apply = (callback: () => void) => { if (request === generation.current) callback(); };
    try {
      if (tab === "jobs") {
        const params = new URLSearchParams({ limit: "50", include_counts: "true", include_dead_letter: "true" });
        if (filter) params.set("status", filter);
        if (cursor) params.set("before_id", String(cursor));
        const data = await readResource(`${apiUrl}/api/v1/jobs?${params}`);
        apply(() => {
          setJobs(previous => cursor ? [...previous, ...(data.jobs || [])] : data.jobs || []);
          setTotals(data.counts || {});
          setNextCursor(data.nextCursor ?? null);
        });
      } else if (tab === "logs") {
        const data = await readResource(`${apiUrl}/api/v1/automation-logs?limit=50&compact=true`);
        apply(() => setLogs(data.logs || []));
      } else {
        // Render each panel independently; one failed optional diagnostic must
        // not erase jobs or hold every tab behind a Promise.all barrier.
        const resources: Array<[string, (value: any) => void]> = tab === "stats"
          ? [["monitor/stats", setStats]]
          : [["worker/status", value => setWorker(value.worker)], ["jobs/health", setJobHealth],
             ["monitor/stats", setStats], ["cognitive/maturity", setMaturity], ["settings/ai/config", setAIConfig],
             ["judge/scorecard", value => setJudgeStatus({mode: value.mode || "deterministic", status: value.calibrated ? value.mode : "NOT_CALIBRATED"})],
             // The summary of Health counts every job, not only the page of the Jobs view.
             ["jobs?limit=1&include_counts=true&include_dead_letter=true", value => setTotals(value.counts || {})]];
        const results = await Promise.allSettled(resources.map(async ([path, setter]) => {
          const value = await readResource(`${apiUrl}/api/v1/${path}`);
          apply(() => setter(value));
        }));
        if (results.some(result => result.status === "rejected")) throw new Error("Some diagnostics are unavailable. Available data is still shown.");
      }
    } catch (error) {
      apply(() => setLoadError(error instanceof Error ? error.message : "Could not load monitor."));
    } finally {
      apply(() => setLoading(false));
    }
  }, [apiUrl, filter, tab]);

  useEffect(() => {
    if (!open) return;
    if (apiUrl === "__demo__") {
      setJobs([]);
      setLogs([]);
      setWorker(null);
      setStats(null);
      setJobHealth(null);
      setMaturity(null);
      setJudgeStatus(null);
      setAIConfig(null);
      return;
    }
    let stopped = false;
    browsingHistory.current = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden && !browsingHistory.current) await loadData();
      if (!stopped) timer = setTimeout(poll, 20_000);
    };
    void poll();
    return () => { stopped = true; generation.current += 1; clearTimeout(timer); };
  }, [apiUrl, open, loadData]);

  const isFailedJob = (job: any) => job.status === "failed" || job.status === "dead_letter";

  async function retryJob(jobId: number) {
    setRetryingJobId(jobId);
    setJobActionStatus("");
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/jobs/${jobId}/retry`, { method: "POST" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || "Retry failed.");
      await loadData();
      setJobActionStatus(`Job #${jobId} queued again.`);
    } catch (error) {
      setJobActionStatus(error instanceof Error ? error.message : "Retry failed.");
    } finally {
      setRetryingJobId(null);
    }
  }

  async function cancelJob(jobId: number) {
    setCancellingJobId(jobId);
    setJobActionStatus("");
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/jobs/${jobId}/cancel`, { method: "POST" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || "Cancel failed.");
      await loadData();
      setJobActionStatus(`Cancellation requested for job #${jobId}.`);
    } catch (error) {
      setJobActionStatus(error instanceof Error ? error.message : "Cancel failed.");
    } finally {
      setCancellingJobId(null);
    }
  }

  const filtered = filter
    ? jobs.filter(
        (j) =>
          (filter === "failed" ? isFailedJob(j) : j.status === filter) ||
          j.type.toLowerCase().includes(filter.toLowerCase())
      )
    : jobs;

  const counts = {
    pending: totals.pending || 0,
    running: (totals.running || 0) + (totals.cancel_requested || 0),
    completed: totals.completed || 0,
    failed: totals.failed || 0,
  };
  const queueSloLabel =
    jobHealth?.slo?.status === "healthy"
      ? "Within target"
      : jobHealth?.slo?.status === "at_risk"
        ? "Approaching limit"
        : "Action required";
  const maturityLabel =
    maturity?.status === "mature" || maturity?.overall?.status === "mature"
      ? "Mature"
      : "Measuring real outcomes";

  if (!open) return null;

  const TABS: { key: MonitorTab; label: string; icon: typeof Activity }[] = [
    { key: "live", label: "Live", icon: GitBranch },
    { key: "agents", label: "Agents", icon: Bot },
    { key: "jobs", label: "Jobs", icon: ListChecks },
    { key: "usage", label: "AI usage", icon: Gauge },
    { key: "health", label: "Health", icon: HeartPulse },
    { key: "logs", label: "Logs", icon: ScrollText },
    { key: "stats", label: "Stats", icon: BarChart3 },
  ];

  return (
    <Dialog title="Monitor" size="xl" onClose={onClose} testId="monitor" bodyClassName="!px-0 !pb-0">
      <div className="bb-tabs" role="group" aria-label="Monitor views">
        {TABS.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" aria-pressed={tab === key} onClick={() => setTab(key)}>
            <Icon className="size-4" aria-hidden="true" />{label}
          </button>
        ))}
        <span className="ml-auto hidden items-center gap-1.5 self-center pr-1 text-2xs text-muted sm:flex" aria-live="polite">
          {loading && <><span className="bb-dot bb-dot--live" style={{ color: "var(--color-muted)" }} aria-hidden="true" />Updating</>}
        </span>
      </div>

      <div className="px-4 pb-6 pt-5 sm:px-6">
        {tab === "live" && <AgentLanes apiUrl={apiUrl} onOpenNote={onOpenNote} />}
        {tab === "agents" && <LiveAgents apiUrl={apiUrl} />}
        {tab === "usage" && <AIUsagePanel apiUrl={apiUrl} />}
        {loadError && (
          <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-[var(--radius-control)] bg-accent-soft px-4 py-3 text-sm text-accent-ink">
            <span>{loadError}</span>
            <button type="button" className="bb-action px-3 text-xs" onClick={() => void loadData()}>Try again</button>
          </div>
        )}

        {tab === "jobs" && (
          <div>
            <div className="sticky top-[3.25rem] z-10 -mx-4 -mt-5 flex flex-wrap gap-2 bg-panel px-4 pb-3 pt-5 sm:-mx-6 sm:px-6" role="group" aria-label="Show jobs">
              {[
                { key: "", label: "All" },
                { key: "pending", label: "Pending" },
                { key: "running", label: "Running" },
                { key: "completed", label: "Completed" },
                { key: "failed", label: "Failed" },
              ].map(({ key, label }) => (
                <button key={key} type="button" className="bb-chip" aria-pressed={filter === key} onClick={() => setFilter(key)}>
                  {label}
                  {Object.keys(totals).length > 0 && (
                    <span className="opacity-60">{((key === "" ? totals.total : counts[key as keyof typeof counts]) || 0).toLocaleString()}</span>
                  )}
                </button>
              ))}
            </div>
            {jobActionStatus && <p className="mb-3 rounded-[var(--radius-control)] bg-surface px-4 py-2.5 text-sm" role="status">{jobActionStatus}</p>}

            {filtered.length === 0 ? (
              loading ? <div className="space-y-2">{[0, 1, 2, 3].map((index) => <div key={index} className="bb-skeleton h-16" />)}</div>
                : (
                  <div className="flex flex-col items-center gap-2 py-12 text-center">
                    <AgentSprite agent={loadError ? "judge" : "memory"} state={loadError ? "waiting" : "idle"} />
                    <p className="text-sm font-medium">{loadError ? "Job history could not be loaded." : "No jobs match this filter."}</p>
                    <p className="text-sm text-muted">{loadError ? "Check that the API is running, then refresh." : "Pick another status, or clear the search."}</p>
                  </div>
                )
            ) : (
              <ul className="bb-subcard divide-y divide-border">
                {filtered.map((job: any) => {
                  const failedJob = isFailedJob(job);
                  const tone = job.status === "completed" ? "var(--color-success)" : failedJob ? "var(--color-danger)" : job.status === "running" ? "#4F7CCB" : "var(--color-muted-faint)";
                  const note = job.payload?.note_path as string | undefined;
                  return (
                    <li key={job.id} className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <span className={`bb-dot ${job.status === "running" ? "bb-dot--live" : ""}`} style={{ color: tone }} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium" title={job.type}>
                            {jobLabel(job.type)}<span className="sr-only"> ({String(job.status).replaceAll("_", " ")})</span>
                          </span>
                          <span className="block truncate text-xs text-muted">
                            {note && onOpenNote
                              ? <button type="button" className="underline decoration-border underline-offset-2 hover:text-foreground" onClick={() => onOpenNote(note)}>{note.split("/").pop()?.replace(/\.md$/, "")}</button>
                              : note?.split("/").pop()?.replace(/\.md$/, "")}
                            {note ? " · " : ""}{jobTime(job)}
                          </span>
                        </span>
                        {job.status === "dead_letter" && <span className="bb-chip !min-h-0 !py-0 text-2xs text-accent-ink">Gave up</span>}
                        <span className="hidden shrink-0 text-2xs tabular-nums text-muted sm:inline" title="Attempts"><span className="sr-only">Attempts: </span>{job.attempts}/{job.max_attempts}</span>
                        {failedJob && (
                          <button type="button" className="bb-action shrink-0 px-3 text-xs" disabled={retryingJobId === job.id} onClick={() => retryJob(job.id)}>
                            <RotateCcw className="size-3.5" aria-hidden="true" />{retryingJobId === job.id ? "Retrying…" : "Retry"}
                          </button>
                        )}
                        {["pending", "running"].includes(job.status) && (
                          <button type="button" className="bb-action bb-action--quiet shrink-0 px-3 text-xs" disabled={cancellingJobId === job.id} onClick={() => cancelJob(job.id)}>
                            {cancellingJobId === job.id ? "Cancelling…" : "Cancel"}
                          </button>
                        )}
                      </div>
                      {job.error_message && <p className="ml-5 mt-2 rounded-[var(--radius-control)] bg-accent-soft px-3 py-2 text-xs leading-5 text-accent-ink">{job.error_message.slice(0, 240)}</p>}
                    </li>
                  );
                })}
              </ul>
            )}
            {nextCursor && <button type="button" className="bb-action mt-3 w-full px-3 text-sm" disabled={loading} onClick={() => void loadData(nextCursor)}>Load older jobs</button>}
          </div>
        )}

        {tab === "health" && (
          <div className="space-y-4">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { label: "Waiting", value: jobHealth?.slo?.pending ?? counts.pending },
                { label: "Running", value: jobHealth?.slo?.running ?? counts.running },
                { label: "Completed", value: counts.completed },
                { label: "Failed", value: counts.failed + (totals.dead_letter || 0), danger: true },
              ].map(({ label, value, danger }) => (
                <div key={label} className="bb-subcard px-4 py-3">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className={`mt-0.5 text-2xl font-semibold tabular-nums ${danger && value ? "text-danger" : ""}`}>{Number(value || 0).toLocaleString()}</dd>
                </div>
              ))}
            </dl>
            <div className="grid gap-3 md:grid-cols-2">
              <HealthCard title="Queue SLO" tone={jobHealth?.slo?.status === "healthy" ? "good" : jobHealth?.slo?.status === "at_risk" ? "warn" : "bad"} status={queueSloLabel}
                detail={`${(jobHealth?.slo?.pending ?? counts.pending).toLocaleString()} waiting · ${(jobHealth?.slo?.running ?? counts.running).toLocaleString()} running · ${jobHealth?.slo?.staleRunning ?? 0} stale`} />
              <HealthCard title="Worker" tone={worker && workerState(worker) === "running" ? "good" : "bad"}
                status={worker ? workerState(worker) === "running" ? "Running" : "Offline" : "Offline"}
                detail={worker ? `${worker.jobs_processed.toLocaleString()} processed · ${worker.errors.toLocaleString()} errors · last signal ${timeAgo(worker.last_heartbeat_at)}` : "No heartbeat received."} />
              <HealthCard title="Model reliability" tone={(stats?.model_invocations?.failed ?? 0) > 0 ? "warn" : "good"}
                status={stats?.model_invocations?.success_rate == null ? "No model calls yet" : `${Math.round(stats.model_invocations.success_rate * 100)}% success`}
                detail={`${(stats?.model_invocations?.total ?? 0).toLocaleString()} calls · ${stats?.model_invocations?.failed ?? 0} failed · ${stats?.model_invocations?.cancelled ?? 0} cancelled`} />
              <HealthCard title="Active AI provider" tone={worker?.active_provider_healthy ? "good" : "bad"}
                status={aiConfig?.provider === "cloud" ? `${aiConfig.cloud_provider || "Cloud"} · ${aiConfig.cloud_model || "No model"}` : `Ollama · ${aiConfig?.ollama_model || "No model"}`}
                detail="Only the configured mode is eligible for model calls." />
              <HealthCard title="Cognitive maturity" tone={maturityLabel === "Mature" ? "good" : "info"} status={maturityLabel}
                detail="Evidence-based report from notes, graph, insights and provenance." />
              {judgeStatus && (
                <HealthCard title="Judge" tone={judgeStatus.status === "NOT_CALIBRATED" ? "warn" : "good"}
                  status={judgeStatus.status === "NOT_CALIBRATED" ? "Deterministic (not calibrated)" : judgeStatus.status.charAt(0).toUpperCase() + judgeStatus.status.slice(1)}
                  detail={`Mode: ${judgeStatus.mode} · Calibrated: ${judgeStatus.status !== "NOT_CALIBRATED" ? "yes" : "no"}`} />
              )}
            </div>
          </div>
        )}

        {tab === "logs" && (
          logs.length === 0
            ? <p className="py-16 text-center text-sm text-muted">{loading ? "Reading the logs…" : "No automation logs yet."}</p>
            : (
              <ol className="bb-subcard divide-y divide-border">
                {logs.map((log) => (
                  <li key={log.id} className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 px-4 py-3 sm:grid-cols-[6rem_minmax(0,1fr)]">
                    <time className="pt-0.5 text-xs tabular-nums text-muted" dateTime={log.created_at} title={serverDate(log.created_at)?.toLocaleString()}>{logTime(log.created_at)}</time>
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{jobLabel(log.action_type)}</p>
                      <p className="truncate text-xs text-muted">{log.target_type}: {log.target_id}</p>
                      {log.description && <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted">{log.description}</p>}
                    </div>
                  </li>
                ))}
              </ol>
            )
        )}

        {tab === "stats" && stats && (
          <div className="space-y-6">
            <section>
              <h3 className="bb-section-title mb-3">Knowledge base <span className="ml-1 text-sm font-normal text-muted">{stats?.vault_graph_pipeline?.vault?.exists ? "Active vault" : "No vault"} · SQLite</span></h3>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <StatBlock label="Notes" value={stats.notes} />
                <StatBlock label="Connections" value={stats.connections} />
                <StatBlock label="Insights" value={stats.insights} />
                <StatBlock label="AI metadata" value={stats.metadata} />
                <StatBlock label="Embeddings" value={stats.embeddings ?? 0} />
              </dl>
            </section>
            <section>
              <h3 className="bb-section-title mb-3">Jobs</h3>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                <StatBlock label="Total" value={stats.jobs?.total ?? 0} />
                <StatBlock label="Completed" value={stats.jobs?.completed ?? 0} />
                <StatBlock label="Failed" value={stats.jobs?.failed ?? 0} />
                <StatBlock label="Pending" value={stats.jobs?.pending ?? 0} />
                <StatBlock label="Per hour" value={stats.jobs?.per_hour ?? 0} />
              </dl>
              <div className="mt-4 grid gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                {stats.job_types && Object.keys(stats.job_types).length > 0 && (
                  <div className="bb-subcard p-4">
                    <h4 className="mb-3 text-sm font-semibold">By type</h4>
                    <ul className="space-y-2.5">
                      {Object.entries(stats.job_types as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([type, count], index, all) => (
                        <li key={type} className="text-sm">
                          <span className="flex justify-between gap-3"><span className="min-w-0 truncate">{jobLabel(type)}</span><span className="tabular-nums text-muted">{count.toLocaleString()}</span></span>
                          <span className="mt-1 block h-1.5 rounded-full bg-panel">
                            <span className="bb-bar block h-full rounded-full bg-[#4F7CCB]" style={{ width: `${Math.max(2, (count / (all[0][1] || 1)) * 100)}%`, "--i": index } as React.CSSProperties} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {stats.recent_completions && stats.recent_completions.length > 0 && (
                  <div className="bb-subcard p-4">
                    <h4 className="mb-3 text-sm font-semibold">Recently finished</h4>
                    <ul className="space-y-2">
                      {stats.recent_completions.slice(0, 10).map((item: any, index: number) => (
                        <li key={index} className="flex items-center justify-between gap-3 text-sm">
                          <span className="min-w-0 truncate">{jobLabel(item.type || "")}</span>
                          <span className="shrink-0 text-xs tabular-nums text-muted">{timeAgo(item.when)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </section>
            <section>
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="bb-section-title">Learning loop</h3>
                <span className="bb-chip !min-h-0 text-2xs">{stats.learning?.policy_version || "feedback-policy.v1"}</span>
              </div>
              <p className="mb-3 max-w-2xl text-sm text-muted">Your feedback changes the context, the generation policy and the Judge. The weights of the model never change in secret.</p>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <StatBlock label="Signals" value={stats.learning?.total_events ?? 0} />
                <StatBlock label="Last 24 hours" value={stats.learning?.events_last_24h ?? 0} />
                <StatBlock label="Positive" value={stats.learning?.positive_events ?? 0} />
                <StatBlock label="Negative" value={stats.learning?.negative_events ?? 0} />
                <StatBlock label="Annotations" value={stats.learning?.neutral_events ?? 0} />
                <StatBlock label="Graph feedback" value={stats.learning?.active_graph_feedback ?? 0} />
              </dl>
              {stats.learning?.by_target && Object.keys(stats.learning.by_target).length > 0 && (
                <p className="mt-3 text-xs text-muted">
                  Targets: {Object.entries(stats.learning.by_target as Record<string, number>).map(([target, count]) => `${target.replace(/_/g, " ")} ${count}`).join(" · ")}
                </p>
              )}
            </section>
          </div>
        )}
        {tab === "stats" && !stats && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">{Array.from({ length: 10 }, (_, index) => <div key={index} className="bb-skeleton h-20" />)}</div>
        )}
      </div>
    </Dialog>
  );
}

const TONES = { good: "var(--color-success)", warn: "var(--color-warning)", bad: "var(--color-danger)", info: "#4F7CCB" } as const;

function HealthCard({ title, status, detail, tone }: { title: string; status: string; detail: string; tone: keyof typeof TONES }) {
  return (
    <div className="bb-subcard p-4">
      <h3 className="text-xs text-muted">{title}</h3>
      <p className="mt-1.5 flex items-center gap-2 text-base font-semibold">
        <span className="bb-dot" style={{ color: TONES[tone] }} aria-hidden="true" />
        <span className="min-w-0 truncate">{status}</span>
      </p>
      <p className="mt-1 text-xs leading-5 text-muted">{detail}</p>
    </div>
  );
}

function logTime(value: string) {
  const date = serverDate(value);
  if (!date) return "";
  const today = new Date().toDateString() === date.toDateString();
  return today ? clockTime(value, true) : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** The last status stays "running" after a crash: only the heartbeat tells the truth. */
function workerState(worker: NonNullable<WorkerInfo>) {
  return Date.now() - serverTime(worker.last_heartbeat_at) > 120_000 ? "offline" : worker.status;
}

function formatMoment(value?: string | null) {
  const date = serverDate(value);
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";
}

function jobTime(job: any) {
  if (job.completed_at) return `${job.status === "completed" ? "finished" : "stopped"} ${recent(job.completed_at)}`;
  if (job.started_at && job.status === "running") return `started ${recent(job.started_at)}`;
  return job.created_at ? `created ${recent(job.created_at)}` : "";
}

/** Words for the last day ("5 min ago"), the date for anything older. */
function recent(value: string) {
  return Date.now() - serverTime(value) < 86_400_000 ? timeAgo(value) : formatMoment(value);
}

function StatBlock({ label, value }: { label: string; value: number }) {
  return (
    <div className="bb-subcard px-4 py-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-xl font-semibold tabular-nums">{Number(value || 0).toLocaleString()}</dd>
    </div>
  );
}
