"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Route } from "next";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useWorkspace, appPath, apiFetch } from "@/contexts/workspace-context";
import { t, tf } from "@/i18n";
import { VoicePromptButton } from "@/components/voice-prompt-button";
import { ThemedProgressBar } from "./themed-progress-bar";
import { CircleHelp, ExternalLink } from "lucide-react";
import { currentWorkspaceReadScope, readResource } from "@/lib/read-resource";
import { LiveAgents } from "@/components/agents/live-agents";
import { WorkspaceCharts } from "./workspace-charts";

type StatusKind = "running" | "completed" | "failed" | "offline" | "queued" | "waiting_provider";

const QUICK_NOTE_MAX_LENGTH = 2_000;

type HomeSummary = {
  status: {
    worker: string;
    workerLastHeartbeat?: string | null;
    ollama: string;
    cloudProvider: string;
    cloudModel: string;
    cloudStatus: StatusKind | string;
    cloudConfigured?: boolean;
    cloudLastTestAt?: string | null;
    remoteContentConsent?: boolean;
    pendingJobs: number;
    activeJobs: number;
    lastProcessingAt?: string | null;
  };
  progress: {
    mode: "determinate" | "indeterminate";
    percent: number;
    active: number;
    pending: number;
    completed: number;
    failed: number;
    currentStep: string;
    lastResult: string;
    status: StatusKind | string;
    estimatedRemainingSeconds?: number | null;
    estimatedRemainingSecondsP50?: number | null;
    estimatedRemainingSecondsP95?: number | null;
    remainingTasks?: number;
  };
  stats: {
    notes: { total: number; createdToday: number; unassimilated: number };
    connections: { total: number; createdToday: number; averageConfidence: number | null };
    concepts: { total: number; newToday: number; withoutPermanentNote: number };
    knowledge: { weakConcepts: number; openGaps: number };
    jobs: { pending: number; active: number; failed: number; completedToday: number; total: number; byStatus?: Record<string, number> };
    ai: { provider: string; model: string; metadata: number; embeddings: number; jobsProcessed: number; errors: number };
  };
  recentNotes: NoteItem[];
  activeJobs: ActiveJob[];
  recentlyCompleted: CompletionItem[];
  recentActivity: ActivityItem[];
  recentConnections: ConnectionItem[];
  graphSummary: {
    nodes: number;
    edges: number;
    orphans: number;
    clusters: number;
    centralNotes: { title: string; path: string; degree: number }[];
    updatedAt?: string | null;
  };
  needsAttention: AttentionItem[];
  jobsByType: Record<string, number>;
};

type NoteItem = { title: string; path: string; folder?: string; status?: string };
type ActiveJob = { id: number; type: string; label: string; notePath?: string; noteTitle?: string; provider?: string; model?: string; elapsedSeconds?: number; progress?: number | null };
type CompletionItem = { id: number; type: string; label: string; noteTitle?: string; completedAt?: string | null };
type ActivityItem = { id?: number; action: string; description: string; technicalDescription?: string; when?: string | null };
type ConnectionItem = { id: number; type: string; confidence: number | null; confidencePercent: number | null; confidenceInterval?: { method?: string }; reason: string; source?: NoteRef | null; target?: NoteRef | null; status?: string };
type NoteRef = { title: string; path: string };
type AttentionItem = { kind: string; title: string; description: string; action: string };
type PipelineProgress = { notePath: string; completed: number; total: number; percent: number; currentStep?: string | null; estimatedRemainingSeconds?: number | null; graphState?: string };

const HOME_CACHE_TTL_MS = 15_000;
const homeCache = new Map<string, { summary: HomeSummary; pipeline: PipelineProgress[]; updatedAt: number }>();

function homeCacheKey(api: string): string | null {
  const scope = currentWorkspaceReadScope();
  return scope ? `${api}\0${scope}` : null;
}

export function HomeView() {
  const w = useWorkspace();
  const router = useRouter();
  const readScope = homeCacheKey(w.api);
  const cachedHome = readScope ? homeCache.get(readScope) : undefined;
  const [storedSummary, setSummary] = useState<HomeSummary | null>(() => cachedHome?.summary || null);
  const [summaryScope, setSummaryScope] = useState(readScope);
  const summary = summaryScope === readScope ? storedSummary : null;
  const [loading, setLoading] = useState(() => !cachedHome);
  const [error, setError] = useState(false);
  const [starterText, setStarterText] = useState("");
  const [askText, setAskText] = useState("");
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [operationsTab, setOperationsTab] = useState<"processing" | "connections" | "activity">("processing");
  const [pipelineProgress, setPipelineProgress] = useState<PipelineProgress[]>(() => cachedHome?.pipeline || []);
  const loadRequestRef = useRef(0);

  const loadSummary = useCallback(async (force = false) => {
    const requestId = ++loadRequestRef.current;
    const cacheKey = readScope;
    const cached = cacheKey ? homeCache.get(cacheKey) : undefined;
    if (!force && cached && Date.now() - cached.updatedAt < HOME_CACHE_TTL_MS) {
      setSummaryScope(cacheKey);
      setSummary(cached.summary);
      setPipelineProgress(cached.pipeline);
      setLoading(false);
      return;
    }
    setLoading(!cached);
    setError(false);
    if (w.demo) {
      setSummary(null);
      setError(true);
      setLoading(false);
      return;
    }
    try {
      // Pipeline progress is supplementary; it must never hold the main summary
      // spinner open when a worker endpoint is slow or unavailable.
      const pipelinePromise = readResource(
        `${w.api}/api/v1/jobs/pipeline-progress`,
        5_000,
      ).catch(() => null);
      const nextSummary = await readResource<HomeSummary>(`${w.api}/api/v1/home/summary`, 15_000);
      if (requestId !== loadRequestRef.current || cacheKey !== homeCacheKey(w.api)) return;
      setSummaryScope(cacheKey);
      setSummary(nextSummary);
      if (cacheKey) {
        homeCache.delete(cacheKey);
        homeCache.set(cacheKey, { summary: nextSummary, pipeline: cached?.pipeline || [], updatedAt: Date.now() });
        while (homeCache.size > 4) homeCache.delete(homeCache.keys().next().value!);
      }
      setLoading(false);
      const pipelinePayload = await pipelinePromise;
      if (requestId !== loadRequestRef.current || cacheKey !== homeCacheKey(w.api)) return;
      const nextPipeline = pipelinePayload
        ? (pipelinePayload.notes || []) as PipelineProgress[]
        : cached?.pipeline || [];
      if (cacheKey) homeCache.set(cacheKey, { summary: nextSummary, pipeline: nextPipeline, updatedAt: Date.now() });
      setPipelineProgress(nextPipeline);
    } catch {
      if (requestId === loadRequestRef.current && cacheKey === homeCacheKey(w.api)) setError(!cached);
    } finally {
      if (requestId === loadRequestRef.current && cacheKey === homeCacheKey(w.api)) setLoading(false);
    }
  }, [w.api, w.demo, readScope]);

  const updateConnectionStatus = useCallback(
    async (id: number, action: "confirm" | "ignore") => {
      const response = await apiFetch(`${w.api}/api/v1/connections/id/${id}/${action}`, {
        method: "POST",
      });
      if (!response.ok) {
        w.toast("Could not update the connection.", "error");
        return;
      }
      w.toast(action === "confirm" ? "Connection confirmed." : "Connection ignored.", "success");
      void loadSummary(true);
    },
    [loadSummary, w],
  );

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    const refresh = () => { void loadSummary(true); };
    window.addEventListener("bb:ai-configuration-changed", refresh);
    return () => window.removeEventListener("bb:ai-configuration-changed", refresh);
  }, [loadSummary]);

  function updateStarterText(value: string) {
    setStarterText(value.slice(0, QUICK_NOTE_MAX_LENGTH));
  }

  async function createNote(content = "") {
    if (creatingDraft || (content.length > 0 && !content.trim())) return;
    setCreatingDraft(true);
    try {
      const created = await w.createDraft(content);
      if (created) {
        setStarterText("");
        void loadSummary(true);
      }
    } finally {
      setCreatingDraft(false);
    }
  }

  if (!summary || error) {
    const overviewFailed = error || !loading;
    return (
      <div className="bb-brain-view flex-1 overflow-y-auto">
        <div className="bb-page-shell px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div className="mb-6">
            <p className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-foreground">
              <span className="size-2 rounded-full bg-accent" aria-hidden="true" />
              BerryBrain
            </p>
            <h1 className="mt-2 text-2xl font-semibold text-foreground">Your knowledge workspace</h1>
            <p className="mt-1 text-sm text-muted">Your notes and Ask remain available while the knowledge overview is unavailable.</p>
          </div>
          <HomeAskBar
            value={askText}
            onChange={setAskText}
            onSubmit={() => {
              if (askText.trim()) router.push(appPath(`/ask?q=${encodeURIComponent(askText.trim())}`) as Route);
            }}
            onOpenWorkspace={() => router.push(appPath("/ask") as Route)}
          />
          <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)]">
            <ComposeCard
              noNotes={w.notes.length === 0}
              value={starterText}
              disabled={creatingDraft}
              onChange={updateStarterText}
              onSubmit={() => createNote(starterText)}
              onCreateEmpty={() => createNote()}
              creating={creatingDraft}
            />
            <section className="flex min-h-44 flex-col justify-center rounded-xl border border-border bg-panel p-5" aria-label={overviewFailed ? "Knowledge overview unavailable" : "Knowledge overview loading"} aria-busy={!overviewFailed}>
              {overviewFailed ? (
                <>
                  <div className="text-sm font-medium text-foreground">{t("loadHomeFailed")}</div>
                  <p className="mt-2 text-xs leading-5 text-muted">Ask and quick capture are still available. Retry the overview when the server responds.</p>
                  <button className="bb-action mt-4 h-9 self-start px-4 text-xs font-medium" onClick={() => void loadSummary(true)}>{t("retry")}</button>
                </>
              ) : (
                <>
                  <div className="flex items-center gap-3" role="status" aria-live="polite">
                    <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-border border-t-accent" aria-hidden="true" />
                    <span className="text-sm font-medium text-foreground">Loading knowledge overview...</span>
                  </div>
                  <p className="mt-2 text-xs leading-5 text-muted">Statistics and processing activity appear here when ready. You can keep working in the meantime.</p>
                </>
              )}
            </section>
          </div>
        </div>
      </div>
    );
  }

  const displayName = w.demo ? "" : (typeof window !== "undefined" ? localStorage.getItem("bb_display_name") || "Owner" : "Owner");
  const noNotes = summary.stats.notes.total === 0 && w.notes.length === 0;
  const progressStatus = normalizeStatus(summary.progress.status);

  return (
    <div className="bb-brain-view flex-1 overflow-y-auto">
      <div className="bb-page-shell px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <HomeHeader
          summary={summary}
          displayName={displayName}
          onActivity={() => router.push(appPath("/activity") as Route)}
          onAsk={() => router.push(appPath("/ask") as Route)}
          onGraph={() => w.setGraphOpen(true)}
        />
        <HomeAskBar
          value={askText}
          onChange={setAskText}
          onSubmit={() => {
            if (!askText.trim()) return;
            router.push(appPath(`/ask?q=${encodeURIComponent(askText.trim())}`) as Route);
          }}
          onOpenWorkspace={() => router.push(appPath("/ask") as Route)}
        />

        <div className="mt-5 grid items-stretch gap-5 xl:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)]">
          <ComposeCard
            noNotes={noNotes}
            value={starterText}
            disabled={creatingDraft}
            onChange={updateStarterText}
            onSubmit={() => createNote(starterText)}
            onCreateEmpty={() => createNote()}
            creating={creatingDraft}
          />
          <AutopilotProgressCard summary={summary} status={progressStatus} onOpenMonitor={() => w.setMonitorOpen(true)} />
        </div>

        {noNotes && (
          <FirstRunGuide
            onCreate={() => createNote()}
            onScan={w.scanVault}
            onGraph={() => w.setGraphOpen(true)}
            onSettings={() => w.setSettingsOpen(true)}
          />
        )}

        <Section title="Agents" className="mt-8">
          <LiveAgents apiUrl={w.api} onOpenNote={(path) => void w.openNote(path)} />
        </Section>

        {summary.needsAttention.length > 0 && <div className="mt-8">
          <NeedsAttentionCard items={summary.needsAttention} onOpenMonitor={() => w.setMonitorOpen(true)} />
        </div>}

        <StatsGrid summary={summary} apiUrl={w.api} onOpenUsage={() => w.setMonitorOpen(true, "usage")} />

        <section className="mt-8 rounded-xl border border-border bg-panel p-5 sm:p-6" aria-label="Operational workspace">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3 border-b border-border/70 pb-4">
            <div>
              <h2 className="text-sm font-semibold text-foreground">Knowledge operations</h2>
              <p className="mt-1 text-xs text-muted">Live processing, new relationships, and recent system decisions.</p>
            </div>
            <div className="flex gap-2">
              <button className="bb-action h-8 px-3 text-xs font-medium" title="Look for new and changed Markdown files" onClick={w.scanVault}>{t("scanVault")}</button>
              <button className="bb-action h-8 px-3 text-xs font-medium" onClick={() => w.setMonitorOpen(true)}>{t("monitor")}</button>
            </div>
          </div>
          <div className="mb-5 flex flex-wrap gap-2" aria-label="Knowledge operations views">
            {([
              ["processing", "Processing", summary.activeJobs.length],
              ["connections", "Connections", summary.recentConnections.length],
              ["activity", "Activity", summary.recentActivity.length],
            ] as const).map(([tab, label, count]) => <button key={tab} type="button" aria-pressed={operationsTab === tab}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${operationsTab === tab ? "bg-accent text-white" : "bg-surface text-muted hover:text-foreground"}`}
              onClick={() => setOperationsTab(tab)}>{label} <span className="ml-1 tabular-nums opacity-85">{count}</span></button>)}
          </div>
          <div className="max-h-96 overflow-y-auto overscroll-contain pr-1" aria-live="polite">
            {operationsTab === "processing" && <ActiveJobsPanel jobs={summary.activeJobs} pipelineProgress={pipelineProgress} onOpenMonitor={() => w.setMonitorOpen(true)} />}
            {operationsTab === "connections" && <RecentConnectionsList connections={summary.recentConnections} onOpenGraph={() => w.setGraphOpen(true)} onUpdateStatus={updateConnectionStatus} />}
            {operationsTab === "activity" && <RecentActivityTimeline activity={summary.recentActivity} completed={summary.recentlyCompleted} />}
          </div>
        </section>

      </div>
    </div>
  );
}

function FirstRunGuide({
  onCreate,
  onScan,
  onGraph,
  onSettings,
}: {
  onCreate: () => void;
  onScan: () => void;
  onGraph: () => void;
  onSettings: () => void;
}) {
  const steps = [
    {
      title: "Capture",
      text: "Write a quick thought or create an empty note.",
      action: "New note",
      onClick: onCreate,
    },
    {
      title: "Import",
      text: "Already have Markdown files? Scan the vault.",
      action: "Scan vault",
      onClick: onScan,
    },
    {
      title: "Connect",
      text: "Open the graph after notes are processed.",
      action: "Open graph",
      onClick: onGraph,
    },
    {
      title: "Configure",
      text: "Set local or cloud AI before using Ask.",
      action: "Settings",
      onClick: onSettings,
    },
  ];

  return (
    <section className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label="First steps">
      {steps.map((step, index) => (
        <button
          key={step.title}
          type="button"
          className="bb-card bb-card--interactive p-5 text-left"
          onClick={step.onClick}
        >
          <div className="flex items-center gap-2.5">
            <span className="grid size-6 place-items-center rounded-full bg-accent text-xs font-semibold text-white">{index + 1}</span>
            <span className="text-sm font-semibold text-foreground">{step.title}</span>
          </div>
          <p className="mt-2.5 min-h-10 text-xs leading-5 text-muted">{step.text}</p>
          <span className="mt-3 inline-flex text-xs font-semibold text-foreground underline decoration-accent underline-offset-4">{step.action}</span>
        </button>
      ))}
    </section>
  );
}

function HomeHeader({
  summary,
  displayName,
  onActivity,
  onAsk,
  onGraph,
}: {
  summary: HomeSummary;
  displayName: string;
  onActivity: () => void;
  onAsk: () => void;
  onGraph: () => void;
}) {
  const usingCloud = Boolean(summary.status.cloudProvider && summary.status.cloudProvider !== "local");
  const providerState = summary.status.cloudStatus;
  const providerStatus = usingCloud
    ? cloudStatusLabel(summary.status.cloudProvider, providerState)
    : "AI · Local";
  const providerTone = usingCloud
    ? providerState === "connected" ? "ok" : providerState === "failed" || providerState === "incomplete" ? "bad" : "muted"
    : summary.status.ollama === "online" ? "ok" : "muted";
  return (
    <header className="bb-brain-hero">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-wide text-foreground">{t("home")}</p>
          <h1 className="mt-1.5 text-2xl font-semibold tracking-tight lg:text-3xl">{displayName ? `${t("homeGreeting")}, ${displayName}.` : `${t("homeGreeting")}.`}</h1>
          <p className="mt-2 text-sm leading-6 text-muted">{t("keepWriting")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <HeaderLink onClick={onActivity}>{t("viewActivity")}</HeaderLink>
          <HeaderLink onClick={onAsk}>Ask</HeaderLink>
          <HeaderLink onClick={onGraph}>{t("viewGraph")}</HeaderLink>
        </div>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <span className="inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1.5 text-xs text-muted ring-1 ring-border">
          <StatusBadge label={`Worker ${summary.status.worker}`} status={summary.status.worker === "running" || summary.status.worker === "online" ? "ok" : "bad"} />
        </span>
        <span className="inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1.5 text-xs text-muted ring-1 ring-border">
          <StatusBadge label={providerStatus} status={providerTone} />
        </span>
        <span className="inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1.5 text-xs text-muted ring-1 ring-border">{quantity(summary.status.activeJobs, "active job")} · {tf("queuedCount", { count: summary.status.pendingJobs.toLocaleString() })}</span>
        {summary.status.lastProcessingAt && (
          <span className="inline-flex items-center gap-2 rounded-full bg-surface px-3 py-1.5 text-xs text-muted ring-1 ring-border">{t("lastProcessing")} {formatTime(summary.status.lastProcessingAt)}</span>
        )}
      </div>
    </header>
  );
}

function HomeAskBar({
  value,
  onChange,
  onSubmit,
  onOpenWorkspace,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onOpenWorkspace: () => void;
}) {
  return (
    <form
      className="bb-card mt-5 flex flex-col gap-3 p-4 sm:flex-row sm:items-center"
      aria-label="Ask your knowledge graph"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent-soft text-foreground" aria-hidden="true">
          <CircleHelp className="size-4 text-accent" />
        </span>
        <div className="min-w-0 flex-1">
          <label htmlFor="home-ask" className="block text-[11px] font-semibold uppercase text-muted">Ask BerryBrain</label>
          <input
            id="home-ask"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="mt-1 w-full border-0 bg-transparent p-0 text-sm text-foreground outline-none placeholder:text-muted"
            placeholder="Ask a question about your notes, concepts, or connections..."
          />
        </div>
      </div>
      <div className="flex w-full items-center gap-2 sm:w-auto">
        <VoicePromptButton value={value} onChange={onChange} />
        <button type="button" className="bb-action grid h-10 w-10 shrink-0 place-items-center" aria-label="Open Ask workspace" title="Open Ask workspace" onClick={onOpenWorkspace}><ExternalLink className="size-4" /></button>
        <button type="submit" disabled={!value.trim()} className="bb-action bb-action--primary h-10 min-w-0 flex-1 px-5 text-sm font-semibold sm:flex-none">
          Ask
        </button>
      </div>
    </form>
  );
}

function ComposeCard({ noNotes, value, disabled, onChange, onSubmit, onCreateEmpty, creating }: { noNotes: boolean; value: string; disabled: boolean; onChange: (value: string) => void; onSubmit: () => void; onCreateEmpty: () => void; creating: boolean }) {
  const canSubmit = Boolean(value.trim()) && !disabled;

  return (
    <div className="bb-card bb-brain-compose h-full p-5 transition focus-within:border-accent sm:p-6">
      <div className="mb-3 flex items-center gap-2">
        <span className="size-2 rounded-full bg-accent" />
        <span className="text-xs font-semibold uppercase text-muted">{t("startWriting")}</span>
      </div>
      <textarea
        aria-label={t("quickNoteLabel")}
        className="min-h-36 w-full resize-none bg-transparent text-sm leading-7 outline-none placeholder:text-muted"
        disabled={disabled}
        maxLength={QUICK_NOTE_MAX_LENGTH}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && canSubmit) {
            event.preventDefault();
            onSubmit();
          }
        }}
        placeholder={noNotes ? t("startFirstNote") : t("startNote")}
        value={value}
      />
      <div className="mt-3 flex flex-col gap-3 border-t border-border/70 pt-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          <span>{tf("noteCharacterCount", { count: value.length, max: QUICK_NOTE_MAX_LENGTH })}</span>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button type="button" className="bb-action px-3 py-2 text-xs" disabled={disabled} onClick={onCreateEmpty}>
            {t("createEmptyDraft")}
          </button>
          <button
            type="button"
            className="bb-action bb-action--primary px-4 py-2 text-xs font-semibold"
            disabled={!canSubmit}
            onClick={onSubmit}
          >
            {creating ? t("creatingNote") : t("createNote")}
          </button>
        </div>
      </div>
    </div>
  );
}

function AutopilotProgressCard({ summary, status, onOpenMonitor }: { summary: HomeSummary; status: StatusKind; onOpenMonitor: () => void }) {
  const running = status === "running";
  const etaCandidates = [
    summary.progress.estimatedRemainingSecondsP50,
    summary.progress.estimatedRemainingSeconds,
  ].filter((value): value is number => typeof value === "number");
  const eta = etaCandidates.length ? Math.max(...etaCandidates) : null;
  const etaP95 = summary.progress.estimatedRemainingSecondsP95;
  const progressDescription = status === "offline"
    ? "Waiting for the Worker"
    : summary.progress.mode === "indeterminate"
    ? eta != null
      ? `${formatEtaRange(eta, etaP95)} until knowledge is up to date`
      : "Estimating the current queue"
    : "Knowledge maintenance is up to date";
  return (
    <button className="bb-card bb-card--interactive flex h-full w-full flex-col items-stretch justify-start p-5 text-left sm:p-6" onClick={onOpenMonitor}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold">{AUTOPILOT_TITLES[status]}</div>
          <p className="mt-1 text-xs text-muted">
            {quantity(summary.progress.active, "active job")} · {tf("queuedCount", { count: summary.progress.pending.toLocaleString() })}
            {(summary.progress.remainingTasks || 0) > summary.progress.active + summary.progress.pending && ` · ${summary.progress.remainingTasks} maintenance tasks remaining`}
          </p>
        </div>
      </div>
      <div className="mt-4">
        <ThemedProgressBar
          value={summary.progress.percent}
          indeterminate={status === "running"}
          status={status}
          description={progressDescription}
        />
      </div>
      <div className="mt-4 grid gap-3 text-xs text-muted sm:grid-cols-2">
        <div><span className="font-medium text-foreground">{running ? t("currentStep") : "Next step"}:</span> {summary.progress.currentStep}</div>
        <div><span className="font-medium text-foreground">{t("lastResult")}:</span> {summary.progress.lastResult}</div>
      </div>
      {running && <div className="mt-3 text-xs text-muted">{t("clickForJobDetails")}</div>}
    </button>
  );
}

const AUTOPILOT_TITLES: Record<StatusKind, string> = {
  completed: t("autopilotUpToDate"),
  running: t("autopilotProcessing"),
  queued: "Autopilot has work in the queue",
  waiting_provider: "Autopilot waits for the AI provider",
  offline: "Autopilot is offline",
  failed: "Autopilot needs attention",
};

function ActiveJobsPanel({ jobs, pipelineProgress, onOpenMonitor }: { jobs: ActiveJob[]; pipelineProgress: { notePath: string; completed: number; total: number; percent: number; currentStep?: string | null; estimatedRemainingSeconds?: number | null; estimatedRemainingSecondsP95?: number | null; graphState?: string }[]; onOpenMonitor: () => void }) {
  const progressByPath = new Map(pipelineProgress.map((p) => [p.notePath, p]));
  return (
    <Section title="Running jobs">
      {jobs.length === 0 ? (
        <EmptyState title={t("allReady")} text={t("noActiveTasks")} />
      ) : (
        <div className="space-y-2.5">
          {jobs.slice(0, 5).map((job) => {
            const pp = job.notePath ? progressByPath.get(job.notePath) : undefined;
            return (
              <button key={job.id} className="bb-subcard w-full p-3.5 text-left transition hover:border-accent" onClick={onOpenMonitor}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">{job.label}</span>
                  <span className="text-xs text-muted">{formatElapsed(job.elapsedSeconds || 0)}</span>
                </div>
                <p className="mt-1 truncate text-xs text-muted">{job.noteTitle || job.notePath || "System"}</p>
                {pp && (
                  <div className="mt-2 flex items-center gap-2">
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-border">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${pp.percent}%` }} />
                    </div>
                    <span className="text-xs text-muted">{tf("pipelineStep", { step: String(pp.completed), total: String(pp.total) })}</span>
                  </div>
                )}
                {pp && <p className="mt-1 text-xs text-muted">Graph {pp.graphState || "waiting"}{pp.estimatedRemainingSeconds != null ? ` · ${formatEtaRange(pp.estimatedRemainingSeconds, pp.estimatedRemainingSecondsP95)}` : " · estimating"}</p>}
                <p className="mt-1 text-xs text-muted">{providerLabel(job.provider || "")}{job.model ? ` · ${job.model}` : ""}</p>
              </button>
            );
          })}
        </div>
      )}
    </Section>
  );
}

function NeedsAttentionCard({ items, onOpenMonitor }: { items: AttentionItem[]; onOpenMonitor: () => void }) {
  if (items.length === 0) {
    return (
      <Section title={t("needsAttention")}>
        <div className="bb-subcard p-4 text-xs text-muted">{t("allGood")}</div>
      </Section>
    );
  }
  return (
    <Section title={t("needsAttention")}>
      <div className="space-y-2.5">
        {items.map((item) => (
          <button key={item.kind} className="bb-subcard w-full p-3.5 text-left transition hover:border-danger" onClick={onOpenMonitor}>
            <div className="text-xs font-semibold text-foreground">{item.title}</div>
            <p className="mt-1 text-xs text-muted">{item.description}</p>
          </button>
        ))}
      </div>
    </Section>
  );
}

const quantity = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString()} ${value === 1 ? one : many}`;

/** Only what there is to say: "+0 today" is not news. */
function details(...parts: Array<[value: number, text: string]>): string {
  return parts.filter(([value]) => value > 0).map(([, text]) => text).join(" · ");
}

function StatsGrid({ summary, apiUrl, onOpenUsage }: { summary: HomeSummary; apiUrl: string; onOpenUsage: () => void }) {
  const s = summary.stats;
  return (
    <Section title={t("stats")} className="mt-8">
      <div className="grid auto-rows-fr gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <StatCard label={t("notes")} value={s.notes.total} detail={details([s.notes.createdToday, `${s.notes.createdToday} new today`], [s.notes.unassimilated, `${s.notes.unassimilated} still to process`]) || "All in the graph"} />
        <StatCard label={t("connections")} value={s.connections.total} detail={details([s.connections.createdToday, `${s.connections.createdToday.toLocaleString()} new today`]) || "No new ones today"} />
        <StatCard label={t("concepts")} value={s.concepts.total} detail={details([s.concepts.newToday, `${s.concepts.newToday.toLocaleString()} new today`], [s.concepts.withoutPermanentNote, `${s.concepts.withoutPermanentNote.toLocaleString()} without a note`]) || "All have a note"} />
        <StatCard label="Jobs today" value={s.jobs.completedToday || 0} detail={details([s.jobs.active, `${s.jobs.active.toLocaleString()} running`], [s.jobs.pending, `${s.jobs.pending.toLocaleString()} in queue`]) || "Queue is empty"} />
        <StatCard label="Search index" value={s.ai.embeddings} detail={s.ai.model ? `${providerLabel(s.ai.provider)} · ${s.ai.model.split("/").pop()}` : "AI is not configured"} />
      </div>
      <WorkspaceCharts stats={s} apiUrl={apiUrl} onOpenUsage={onOpenUsage} />
    </Section>
  );
}

function RecentConnectionsList({
  connections,
  onOpenGraph,
  onUpdateStatus,
}: {
  connections: ConnectionItem[];
  onOpenGraph: () => void;
  onUpdateStatus: (id: number, action: "confirm" | "ignore") => void;
}) {
  return (
    <Section title={t("recentConnections")}>
      {connections.length === 0 ? (
        <EmptyState title={t("noConnectionsYet")} text={t("autopilotCreatesRelations")} />
      ) : (
        <div className="divide-y divide-border/70">
          {connections.slice(0, 5).map((connection) => (
            <div key={connection.id} className="py-3.5 first:pt-0">
              <div className="text-xs font-semibold text-foreground">
                {connection.source?.title || t("origin")} ↔ {connection.target?.title || t("destination")}
              </div>
              <details className="mt-1.5 text-xs leading-5 text-muted"><summary className="cursor-pointer font-medium text-foreground">Why this connection?</summary><p className="mt-1">{connection.reason || t("noReason")}</p></details>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted">
                <span title="Support from recorded signals, not probability of truth">Evidence support: {connection.confidenceInterval?.method === "empirical-bernstein-bounded-signals-v1" ? "Needs recalculation" : typeof connection.confidencePercent === "number" ? `${connection.confidencePercent}%` : "Not evaluated"}</span>
                <span className="rounded-full border border-border bg-surface px-2.5 py-0.5 text-foreground">{connection.status || t("suggested")}</span>
                <button className="bb-action px-2.5 py-1" onClick={onOpenGraph}>{t("viewInGraph")}</button>
                {connection.status !== "confirmed" && (
                  <button className="bb-action px-2.5 py-1" onClick={() => onUpdateStatus(connection.id, "confirm")}>{t("confirm")}</button>
                )}
                {connection.status !== "ignored" && (
                  <button className="bb-action bb-action--danger px-2.5 py-1" onClick={() => onUpdateStatus(connection.id, "ignore")}>{t("ignore")}</button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function RecentActivityTimeline({ activity, completed }: { activity: ActivityItem[]; completed: CompletionItem[] }) {
  return (
    <Section title={t("recentActivity")}>
      <div className="grid gap-6 md:grid-cols-2">
        <div className="min-w-0">
          <div className="mb-3 text-xs font-semibold uppercase text-muted">{t("doneRecently")}</div>
          {completed.length === 0 ? <p className="text-xs text-muted">{t("noRecentResults")}</p> : (
            <div className="relative space-y-2 border-l-2 border-border pl-4">
              {completed.slice(0, 5).map((item) => (
                <div key={item.id} className="relative">
                  <span aria-hidden="true" className="absolute -left-[21px] top-2 size-2 rounded-full bg-success" />
                  <RowLine left={item.label} right={formatTime(item.completedAt)} />
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="min-w-0">
          <div className="mb-3 text-xs font-semibold uppercase text-muted">{t("autoQueue")}</div>
          {activity.length === 0 ? <p className="text-xs text-muted">{t("noRecentActivity")}</p> : (
            <div className="relative space-y-2 border-l-2 border-border pl-4">
              {activity.slice(0, 5).map((item, index) => (
                <div key={item.id || index} className="relative">
                  <span aria-hidden="true" className="absolute -left-[21px] top-2 size-2 rounded-full bg-accent" />
                  <RowLine left={item.description} right={formatTime(item.when)} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Section>
  );
}

function Section({ title, children, className = "", elevated = false }: { title: string; children: ReactNode; className?: string; elevated?: boolean }) {
  return (
    <section className={`${elevated ? "border-t-2 border-accent pt-4" : ""} ${className}`}>
      <h2 className="bb-section-title mb-4 text-xs font-semibold uppercase">{title}</h2>
      {children}
    </section>
  );
}

function StatCard({ label, value, detail }: { label: string; value: number | string; detail?: string }) {
  return (
    <div className="bb-subcard h-full px-4 py-3.5 text-left">
      <div className="text-2xl font-semibold tabular-nums text-foreground">{typeof value === "number" ? value.toLocaleString() : value}</div>
      <div className="mt-0.5 text-xs font-semibold uppercase text-muted">{label}</div>
      {detail && <div className="mt-2 truncate text-xs leading-5 text-muted" title={detail}>{detail}</div>}
    </div>
  );
}

function EmptyState({ title, text }: { title: string; text: string }) {
  return (
    <div className="bb-subcard p-4 text-xs">
      <div className="font-semibold text-foreground">{title}</div>
      <p className="mt-1 text-muted">{text}</p>
    </div>
  );
}

function RowLine({ left, right }: { left: string; right?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1 text-xs text-foreground">
      <span className="min-w-0 truncate">{left}</span>
      {right && <span className="shrink-0 tabular-nums text-muted">{right}</span>}
    </div>
  );
}

function StatusBadge({ label, status }: { label: string; status: "ok" | "bad" | "muted" }) {
  const color = status === "ok" ? "var(--color-success)" : status === "bad" ? "var(--color-danger)" : "var(--color-muted)";
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="size-1.5 rounded-full" style={{ background: color }} />
      {label}
    </span>
  );
}

function HeaderLink({ children, onClick, primary }: { children: ReactNode; onClick: () => void; primary?: boolean }) {
  const cls = primary
    ? "bb-action bb-action--primary px-3 py-1.5 text-[11px] font-semibold"
    : "bb-action px-2.5 py-1.5 text-[11px] font-medium";
  return <button className={cls} onClick={onClick}>{children}</button>;
}

function normalizeStatus(status: string): StatusKind {
  if (status === "failed" || status === "offline" || status === "queued" || status === "waiting_provider" || status === "completed") return status;
  return "running";
}

function providerLabel(provider: string) {
  if (provider === "opencode-zen") return "OpenCode Zen";
  if (provider === "nvidia-nim") return "NVIDIA NIM";
  if (provider === "cloud") return "Cloud";
  if (provider === "local") return "Local";
  return provider || "AI";
}

function cloudStatusLabel(provider: string, status: string) {
  const name = providerLabel(provider);
  const suffix: Record<string, string> = {
    connected: "connected",
    configured: "configured, not tested",
    disabled: "disabled by privacy setting",
    incomplete: "setup incomplete",
    failed: "connection failed",
  };
  return `AI · ${name} ${suffix[status] || status}`;
}

function formatTime(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatElapsed(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}min`;
}

function formatEta(seconds: number) {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
}

function formatEtaRange(p50: number, p95?: number | null) {
  const lower = Math.max(0, p50);
  const upper = Math.max(lower, p95 ?? lower);
  if (upper <= lower) return `About ${formatEta(lower)}`;
  return `${formatEta(lower)}-${formatEta(upper)} estimated`;
}
