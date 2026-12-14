"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readResource } from "@/lib/read-resource";
import { LiveAgents } from "@/components/agents/live-agents";
import { AIUsagePanel } from "@/components/ai-usage";
import { apiFetch, type MonitorTab } from "@/contexts/workspace-context";
import { jobLabel } from "@/lib/job-labels";
import { useDialog } from "@/lib/use-dialog";
import { X } from "lucide-react";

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

export function ObservabilityPanel({ open, apiUrl, initialTab = "jobs", onOpenNote, onClose }: Props) {
  const [tab, setTab] = useState<MonitorTab>(initialTab);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialog(open, dialogRef, onClose);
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
    if (apiUrl === "__demo__" || tab === "agents" || tab === "usage") return;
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
             ["judge/scorecard", value => setJudgeStatus({mode: value.mode || "deterministic", status: value.calibrated ? value.mode : "NOT_CALIBRATED"})]];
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

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-4 sm:pt-16">
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-[2px]"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
      />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="monitor-title" tabIndex={-1}
        className="bb-card bb-card--elevated relative z-50 flex max-h-[calc(100dvh-2rem)] w-full max-w-[94vw] flex-col overflow-hidden outline-none sm:max-h-[80vh] sm:w-[860px]">
        <div className="flex shrink-0 items-center justify-between px-4 py-3 sm:px-6">
          <h2 id="monitor-title" className="text-base font-semibold tracking-tight">Monitor</h2>
          <button
            type="button"
            className="bb-icon-button"
            onClick={onClose}
            aria-label="Close"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-4 sm:px-6" role="group" aria-label="Monitor views">
          {([
            { key: "jobs", label: "Jobs" },
            { key: "agents", label: "Agents" },
            { key: "usage", label: "AI usage" },
            { key: "health", label: "Health" },
            { key: "logs", label: "Logs" },
            { key: "stats", label: "Stats" },
          ] as { key: MonitorTab; label: string }[]).map(({ key, label }) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              className={`-mb-px shrink-0 border-b-2 px-3 py-2 text-xs font-medium transition ${
                tab === key
                  ? "border-accent text-foreground"
                  : "border-transparent text-muted hover:text-foreground"
              }`}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-6 pt-2 sm:px-6">
          {tab === "agents" && <div className="pt-2"><LiveAgents apiUrl={apiUrl} onOpenNote={onOpenNote} /></div>}
          {tab === "usage" && <AIUsagePanel apiUrl={apiUrl} />}
          {loading && <p className="py-2 text-xs text-muted" role="status">Loading {tab}…</p>}
          {loadError && <div role="alert" className="my-2 rounded-lg border border-danger/30 p-3 text-xs text-danger">{loadError} <button className="underline" onClick={() => void loadData()}>Retry</button></div>}
          {tab === "jobs" && (
            <div>
              <div className="sticky -top-2 z-10 -mx-4 flex flex-wrap gap-1 bg-panel px-4 pb-3 pt-2 sm:-mx-6 sm:px-6">
                {[
                  { key: "", label: "All" },
                  { key: "pending", label: "Pending" },
                  { key: "running", label: "Running" },
                  { key: "completed", label: "Completed" },
                  { key: "failed", label: "Failed" },
                ].map(({ key, label }) => (
                  <button
                    key={key}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                      filter === key
                        ? "bg-foreground text-background"
                        : "bg-surface text-muted ring-1 ring-inset ring-border hover:text-foreground"
                    }`}
                    type="button"
                    aria-pressed={filter === key}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                    {Object.keys(totals).length > 0 && (
                      <span className="ml-1 opacity-60">
                        {((key === "" ? totals.total : counts[key as keyof typeof counts]) || 0).toLocaleString()}
                      </span>
                    )}
                  </button>
                ))}
              </div>
              {jobActionStatus && (
                <div className="mb-2 rounded-lg bg-accent/10 px-3 py-2 text-[11px] text-foreground ring-1 ring-accent/20">
                  {jobActionStatus}
                </div>
              )}

              <div className="mt-2 space-y-1.5">
                {filtered.length === 0 ? (
                  <div className="py-12 text-center text-xs text-muted">
                    {loading ? "Loading jobs…" : loadError ? "Job history could not be loaded." : "No jobs match this filter."}
                  </div>
                ) : (
                  filtered.map((job: any) => {
                    const dot =
                      job.status === "completed" ? "bg-success" :
                      isFailedJob(job) ? "bg-danger" :
                      job.status === "running" ? "bg-[#4F7CCB]" : "bg-muted-faint";
                    return (
                      <div key={job.id} className="bb-subcard px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className={`inline-block size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate text-xs font-medium" title={job.type}>{jobLabel(job.type)}<span className="sr-only"> ({String(job.status).replaceAll("_", " ")})</span></span>
                          {job.status === "dead_letter" && (
                            <span className="rounded-md bg-danger/10 px-1.5 py-0.5 text-[10px] font-medium text-foreground ring-1 ring-danger/20">
                              gave up
                            </span>
                          )}
                          <span className="shrink-0 text-[11px] tabular-nums text-muted" title="Attempts">
                            <span className="sr-only">Attempts: </span>{job.attempts}/{job.max_attempts}
                          </span>
                          {isFailedJob(job) && (
                            <button
                              className="bb-action shrink-0 px-2.5 py-1 text-[11px] font-medium"
                              disabled={retryingJobId === job.id}
                              onClick={() => retryJob(job.id)}
                            >
                              {retryingJobId === job.id ? "Retrying..." : "Retry"}
                            </button>
                          )}
                          {["pending", "running"].includes(job.status) && (
                            <button
                              className="bb-action shrink-0 px-2.5 py-1 text-[11px] font-medium"
                              disabled={cancellingJobId === job.id}
                              onClick={() => cancelJob(job.id)}
                            >
                              {cancellingJobId === job.id ? "Cancelling..." : "Cancel"}
                            </button>
                          )}
                        </div>
                        <div className="mt-1.5 pl-[18px]">
                          <span className="block truncate text-[11px] text-muted">
                            {[job.payload?.note_path, jobTime(job)].filter(Boolean).join(" · ")}
                          </span>
                        </div>
                        {job.error_message && (
                          <div className="mt-2 pl-[18px] text-[11px] leading-relaxed text-danger">
                            {job.error_message.slice(0, 200)}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
              {nextCursor && <button className="bb-action mt-3 w-full px-3 py-2 text-xs" disabled={loading} onClick={() => void loadData(nextCursor)}>Load older jobs</button>}
            </div>
          )}

          {tab === "health" && (
            <div className="space-y-4 pt-2">
              <div className="bb-subcard p-5">
                <div className="text-xs font-medium text-muted">Queue SLO</div>
                <div className="mt-3 flex items-center gap-2">
                  <span className={`inline-block size-2 rounded-full ${
                    jobHealth?.slo?.status === "healthy"
                      ? "bg-success"
                      : jobHealth?.slo?.status === "at_risk"
                        ? "bg-warning"
                        : "bg-danger"
                  }`} />
                  <span className="text-sm font-medium">{queueSloLabel}</span>
                </div>
                <div className="mt-2 text-[10px] text-muted">
                  Pending {jobHealth?.slo?.pending ?? counts.pending} · Running {jobHealth?.slo?.running ?? counts.running} · Stale {jobHealth?.slo?.staleRunning ?? 0}
                </div>
              </div>

              <div className="bb-subcard p-5">
                <div className="text-xs font-medium text-muted">Cognitive maturity</div>
                <div className="mt-3 flex items-center gap-2">
                  <span className={`inline-block size-2 rounded-full ${maturityLabel === "Mature" ? "bg-success" : "bg-[#4F7CCB]"}`} />
                  <span className="text-sm font-medium">{maturityLabel}</span>
                </div>
                <div className="mt-2 text-[10px] text-muted">
                  Evidence-based maturity report from notes, graph, insights, and provenance.
                </div>
              </div>

              <div className="bb-subcard p-5">
                <div className="text-xs font-medium text-muted">Model reliability</div>
                <div className="mt-3 flex items-center gap-2">
                  <span className={`inline-block size-2 rounded-full ${
                    (stats?.model_invocations?.failed ?? 0) > 0 ? "bg-warning" : "bg-success"
                  }`} />
                  <span className="text-sm font-medium">
                    {stats?.model_invocations?.success_rate == null
                      ? "No model calls yet"
                      : `${Math.round(stats.model_invocations.success_rate * 100)}% success`}
                  </span>
                </div>
                <div className="mt-2 text-[10px] text-muted">
                  {stats?.model_invocations?.total ?? 0} calls · {stats?.model_invocations?.failed ?? 0} failed · {stats?.model_invocations?.cancelled ?? 0} cancelled
                </div>
              </div>

              <div className="bb-subcard p-5">
                <div className="text-xs font-medium text-muted">Worker</div>
                {worker ? (
                  <div className="mt-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className={`inline-block size-2 rounded-full ${workerState(worker) === "running" ? "bg-success" : "bg-danger"}`} />
                      <span className="text-sm font-medium">{workerState(worker)}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs text-muted">
                      <div>Processed: <span className="tabular-nums text-foreground">{worker.jobs_processed}</span></div>
                      <div>Errors: <span className="tabular-nums text-foreground">{worker.errors}</span></div>
                      <div className="col-span-2">
                        Heartbeat: <span className="text-foreground">{formatMoment(worker.last_heartbeat_at)}</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-muted">Offline. No heartbeat received.</p>
                )}
              </div>

              <div className="bb-subcard p-5">
                <div className="text-xs font-medium text-muted">Active AI provider</div>
                <div className="mt-3 flex items-center gap-2">
                  <span className={`inline-block size-2 rounded-full ${worker?.active_provider_healthy ? "bg-success" : "bg-danger"}`} />
                  <span className="text-sm font-medium">
                    {aiConfig?.provider === "cloud"
                      ? `${aiConfig.cloud_provider || "Cloud"} · ${aiConfig.cloud_model || "No model"}`
                      : `Ollama · ${aiConfig?.ollama_model || "No model"}`}
                  </span>
                </div>
                <p className="mt-2 text-[10px] text-muted">Only the configured mode is eligible for model calls.</p>
              </div>

              {judgeStatus && (
                <div className="bb-subcard p-5">
                  <div className="text-xs font-medium text-muted">Judge</div>
                  <div className="mt-3 flex items-center gap-2">
                    <span className={`inline-block size-2 rounded-full ${
                      judgeStatus.status === "NOT_CALIBRATED" ? "bg-warning" : "bg-success"
                    }`} />
                    <span className="text-sm font-medium">
                      Judge: {judgeStatus.status === "NOT_CALIBRATED" ? "deterministic (not calibrated)" : judgeStatus.status}
                    </span>
                  </div>
                  <div className="mt-2 text-[10px] text-muted">
                    Mode: {judgeStatus.mode} · Calibrated: {judgeStatus.status !== "NOT_CALIBRATED" ? "Yes" : "No"}
                  </div>
                </div>
              )}

              <div className="bb-subcard p-5">
                <div className="mb-3 text-xs font-medium text-muted">Summary</div>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  {[
                    { label: "Pending", value: counts.pending, color: "text-muted" },
                    { label: "Active", value: counts.running, color: "text-foreground" },
                    { label: "Completed", value: counts.completed, color: "text-foreground" },
                    { label: "Failed", value: counts.failed, color: "text-danger" },
                  ].map(({ label, value, color }) => (
                    <div key={label} className="text-center">
                      <div className={`text-xl font-semibold tabular-nums ${color}`}>{value.toLocaleString()}</div>
                      <div className="mt-0.5 text-[10px] text-muted">{label}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === "logs" && (
            <div className="space-y-1.5 pt-2">
              {logs.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted">No AI logs.</div>
              ) : (
                logs.map((log) => (
                  <div key={log.id} className="bb-subcard px-4 py-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium">{jobLabel(log.action_type)}</span>
                      <span className="text-[11px] tabular-nums text-muted">
                        {new Date(log.created_at).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-muted">
                      {log.target_type}: {log.target_id}
                    </div>
                    {log.description && (
                      <div className="mt-1 text-[11px] text-muted">{log.description.slice(0, 150)}</div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {tab === "stats" && stats && (
            <div className="space-y-4 pt-2">
              <div className="bb-subcard p-5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-medium text-muted">Install Mode</div>
                  <div className="text-[10px] text-muted">
                    {stats?.vault_graph_pipeline?.vault?.exists ? "Active vault" : "No vault"} · SQLite KB
                  </div>
                </div>
              </div>
              <div className="bb-subcard p-5">
                <div className="text-xs font-medium text-muted">Vault</div>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <StatBlock label="Notes" value={stats.notes} />
                  <StatBlock label="Connections" value={stats.connections} />
                  <StatBlock label="Insights" value={stats.insights} />
                  <StatBlock label="AI metadata" value={stats.metadata} />
                  <StatBlock label="Embeddings" value={stats.embeddings ?? 0} />
                </div>
              </div>

              <div className="bb-subcard p-5">
                <div className="text-xs font-medium text-muted">Jobs</div>
                <div className="mt-3 grid grid-cols-3 gap-3">
                  <StatBlock label="Total" value={stats.jobs?.total ?? 0} />
                  <StatBlock label="Completed" value={stats.jobs?.completed ?? 0} />
                  <StatBlock label="Failed" value={stats.jobs?.failed ?? 0} />
                  <StatBlock label="Pending" value={stats.jobs?.pending ?? 0} />
                  <StatBlock label="Per hour" value={stats.jobs?.per_hour ?? 0} />
                </div>
                {stats.job_types && Object.keys(stats.job_types).length > 0 && (
                  <div className="mt-4">
                    <div className="text-[11px] text-muted-soft mb-2">By type</div>
                    <div className="space-y-2">
                      {Object.entries(stats.job_types as Record<string, number>).map(([type, count]) => (
                        <div key={type} className="flex items-center justify-between">
                          <span className="min-w-0 truncate text-xs text-muted">{jobLabel(type)}</span>
                          <div className="flex items-center gap-2">
                            <div className="h-2 w-24 overflow-hidden rounded-full bg-border">
                              <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, count / (stats.jobs?.completed || 1) * 100)}%` }} />
                            </div>
                            <span className="w-12 text-right text-xs font-medium tabular-nums">{count.toLocaleString()}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {stats.recent_completions && stats.recent_completions.length > 0 && (
                  <div className="mt-4">
                    <div className="text-[11px] text-muted-soft mb-2">Recent ({stats.recent_completions.length})</div>
                    <div className="space-y-1">
                      {stats.recent_completions.slice(0, 8).map((c: any, i: number) => (
                        <div key={i} className="flex items-center justify-between text-[11px] text-muted">
                          <span>{jobLabel(c.type || "")}</span>
                          <span className="tabular-nums">{c.when?.slice(11, 19)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="bb-subcard p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-muted">Learning loop</div>
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-soft">
                      User feedback adapts future context, generation policy, and Judge validation. Model weights are not silently fine-tuned.
                    </p>
                  </div>
                  <span className="rounded-lg bg-surface px-2 py-1 text-[10px] text-muted">
                    {stats.learning?.policy_version || "feedback-policy.v1"}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <StatBlock label="Signals" value={stats.learning?.total_events ?? 0} />
                  <StatBlock label="Last 24 hours" value={stats.learning?.events_last_24h ?? 0} />
                  <StatBlock label="Positive" value={stats.learning?.positive_events ?? 0} />
                  <StatBlock label="Negative" value={stats.learning?.negative_events ?? 0} />
                  <StatBlock label="Annotations" value={stats.learning?.neutral_events ?? 0} />
                  <StatBlock label="Active graph feedback" value={stats.learning?.active_graph_feedback ?? 0} />
                </div>
                {stats.learning?.by_target && Object.keys(stats.learning.by_target).length > 0 && (
                  <p className="mt-3 text-[10px] text-muted-soft">
                    Targets: {Object.entries(stats.learning.by_target as Record<string, number>)
                      .map(([target, count]) => `${target.replace(/_/g, " ")} ${count}`)
                      .join(" · ")}
                  </p>
                )}
              </div>
            </div>
          )}
          {tab === "stats" && !stats && (
            <div className="py-12 text-center text-xs text-muted">Loading...</div>
          )}
        </div>
      </div>
    </div>
  );
}

/** The last status stays "running" after a crash: only the heartbeat tells the truth. */
function workerState(worker: NonNullable<WorkerInfo>) {
  return Date.now() - Date.parse(worker.last_heartbeat_at) > 120_000 ? "offline" : worker.status;
}

function formatMoment(value?: string | null) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "";
}

function jobTime(job: any) {
  if (job.completed_at) return `${job.status === "completed" ? "finished" : "stopped"} ${formatMoment(job.completed_at)}`;
  if (job.started_at && job.status === "running") return `started ${formatMoment(job.started_at)}`;
  return job.created_at ? `created ${formatMoment(job.created_at)}` : "";
}

function StatBlock({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-border bg-panel px-3 py-2 text-center">
      <div className="text-lg font-semibold tabular-nums">{value.toLocaleString()}</div>
      <div className="text-[10px] text-muted-soft">{label}</div>
    </div>
  );
}
