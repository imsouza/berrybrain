"use client";

import { serverDate } from "@/lib/dates";
import { useCallback, useLayoutEffect, useEffect, useRef, useState } from "react";
import type { Route } from "next";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useWorkspace, appPath, apiFetch } from "@/contexts/workspace-context";
import { t, tf } from "@/i18n";
import { VoicePromptButton } from "@/components/voice-prompt-button";
import { ThemedProgressBar } from "./themed-progress-bar";
import { ArrowRight, ExternalLink, PenLine, RefreshCw, Sparkles } from "lucide-react";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { CountUp } from "@/components/ui/count-up";
import { greeting, useOwnerName } from "@/lib/use-owner-name";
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

/** The last overview of this tab, so that a reload shows it at once while a fresh one loads. */
const STORED_HOME = "bb_home_overview";
type StoredHome = { key: string; summary: HomeSummary; pipeline: PipelineProgress[]; updatedAt: number };

function readStoredHome(key: string | null): StoredHome | undefined {
  if (!key || typeof window === "undefined") return undefined;
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(STORED_HOME) || "null") as StoredHome | null;
    return stored?.key === key && stored.summary?.stats ? stored : undefined;
  } catch {
    return undefined;
  }
}

function storeHome(key: string, entry: { summary: HomeSummary; pipeline: PipelineProgress[]; updatedAt: number }) {
  try {
    window.sessionStorage.setItem(STORED_HOME, JSON.stringify({ key, ...entry }));
  } catch { /* A full or closed storage only costs the instant reload. */ }
}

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
  const ownerName = useOwnerName(w.api, !w.demo);

  // After a reload the memory is empty, but this tab kept the last overview: it is
  // shown before the first paint and replaced when the fresh one arrives.
  useLayoutEffect(() => {
    if (storedSummary || !readScope) return;
    const stored = readStoredHome(readScope);
    if (!stored) return;
    homeCache.set(readScope, { summary: stored.summary, pipeline: stored.pipeline, updatedAt: 0 });
    setSummaryScope(readScope);
    setSummary(stored.summary);
    setPipelineProgress(stored.pipeline);
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readScope]);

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
        storeHome(cacheKey, { summary: nextSummary, pipeline: cached?.pipeline || [], updatedAt: Date.now() });
      }
      setLoading(false);
      const pipelinePayload = await pipelinePromise;
      if (requestId !== loadRequestRef.current || cacheKey !== homeCacheKey(w.api)) return;
      const nextPipeline = pipelinePayload
        ? (pipelinePayload.notes || []) as PipelineProgress[]
        : cached?.pipeline || [];
      if (cacheKey) {
        homeCache.set(cacheKey, { summary: nextSummary, pipeline: nextPipeline, updatedAt: Date.now() });
        storeHome(cacheKey, { summary: nextSummary, pipeline: nextPipeline, updatedAt: Date.now() });
      }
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
          <HomeHeader
            summary={null}
            displayName={ownerName}
            onActivity={() => router.push(appPath("/activity") as Route)}
            onGraph={() => w.setGraphOpen(true)}
          >
            <HomeAskBar
              hero
              value={askText}
              onChange={setAskText}
              onSubmit={() => {
                if (askText.trim()) router.push(appPath(`/ask?q=${encodeURIComponent(askText.trim())}`) as Route);
              }}
              onOpenWorkspace={() => router.push(appPath("/ask") as Route)}
            />
          </HomeHeader>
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
            <section className="bb-card flex min-h-44 flex-col p-5 sm:p-6" aria-label={overviewFailed ? "Knowledge overview unavailable" : "Knowledge overview loading"} aria-busy={!overviewFailed}>
              {overviewFailed ? (
                <div className="my-auto">
                  <div className="text-sm font-medium text-foreground">{t("loadHomeFailed")}</div>
                  <p className="mt-2 text-sm leading-6 text-muted">Ask and quick capture are still available. Retry the overview when the server responds.</p>
                  <button type="button" className="bb-action mt-4 h-9 self-start px-4 text-sm" onClick={() => void loadSummary(true)}>{t("retry")}</button>
                </div>
              ) : (
                <>
                  <span className="sr-only" role="status">Loading knowledge overview...</span>
                  <div className="bb-skeleton h-5 w-48" />
                  <div className="bb-skeleton mt-3 h-4 w-64 max-w-full" />
                  <div className="bb-skeleton mt-5 h-2 w-full" />
                  <div className="mt-5 grid grid-cols-2 gap-3">
                    <div className="bb-skeleton h-12" />
                    <div className="bb-skeleton h-12" />
                  </div>
                </>
              )}
            </section>
          </div>
          {!overviewFailed && (
            <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden="true">
              {[0, 1, 2, 3].map((item) => <div key={item} className="bb-skeleton h-24" />)}
            </div>
          )}
        </div>
      </div>
    );
  }

  const noNotes = summary.stats.notes.total === 0 && w.notes.length === 0;
  const progressStatus = normalizeStatus(summary.progress.status);

  return (
    <div className="bb-brain-view flex-1 overflow-y-auto">
      <div className="bb-page-shell px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        <HomeHeader
          summary={summary}
          displayName={ownerName}
          onActivity={() => router.push(appPath("/activity") as Route)}
          onGraph={() => w.setGraphOpen(true)}
        >
          <HomeAskBar
            hero
            value={askText}
            onChange={setAskText}
            onSubmit={() => {
              if (!askText.trim()) return;
              router.push(appPath(`/ask?q=${encodeURIComponent(askText.trim())}`) as Route);
            }}
            onOpenWorkspace={() => router.push(appPath("/ask") as Route)}
          />
        </HomeHeader>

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

        <Section title="Agents" className="mt-10" action={<button type="button" className="bb-action bb-action--quiet px-3 text-sm" onClick={() => w.setMonitorOpen(true, "live")}>Live view <ArrowRight className="size-4" aria-hidden="true" /></button>}>
          <LiveAgents apiUrl={w.api} />
        </Section>

        {summary.needsAttention.length > 0 && <div className="mt-10">
          <NeedsAttentionCard items={summary.needsAttention} onOpenMonitor={() => w.setMonitorOpen(true, "jobs")} />
        </div>}

        <StatsGrid summary={summary} apiUrl={w.api} onOpenUsage={() => w.setMonitorOpen(true, "usage")} />

        <section className="bb-card mt-10 p-5 sm:p-6" aria-label="Operational workspace">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="bb-section-title">Knowledge operations</h2>
              <p className="mt-1 text-sm text-muted">Notes on their way to the graph, new relationships, and recent decisions.</p>
            </div>
            <div className="flex gap-2">
              <button className="bb-action px-3 text-sm" title="Look for new and changed Markdown files" onClick={w.scanVault}><RefreshCw className="size-4" aria-hidden="true" />{t("scanVault")}</button>
              <button className="bb-action px-3 text-sm" onClick={() => w.setMonitorOpen(true)}>{t("monitor")}</button>
            </div>
          </div>
          <div className="bb-segmented mb-5" role="group" aria-label="Knowledge operations views">
            {([
              ["processing", "Processing", summary.activeJobs.length],
              ["connections", "Connections", summary.recentConnections.length],
              ["activity", "Activity", summary.recentActivity.length],
            ] as const).map(([tab, label, count]) => <button key={tab} type="button" aria-pressed={operationsTab === tab}
              onClick={() => setOperationsTab(tab)}>{label} <span className="tabular-nums opacity-70">{count}</span></button>)}
          </div>
          <div className="max-h-[28rem] overflow-y-auto overscroll-contain pr-1" aria-live="polite">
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
  onGraph,
  children,
}: {
  summary: HomeSummary | null;
  displayName: string;
  onActivity: () => void;
  onGraph: () => void;
  children: ReactNode;
}) {
  const today = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const head = (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="max-w-2xl">
        <p className="bb-rise text-sm text-muted first-letter:uppercase">{today}</p>
        <h1 className="bb-rise mt-1 text-3xl font-semibold tracking-tight lg:text-[2.5rem] lg:leading-[1.15]" style={{ "--i": 1 } as React.CSSProperties}>
          {greeting()}{displayName ? `, ${displayName}` : ""}.
        </h1>
        <p className="bb-rise mt-2 text-base leading-7 text-muted" style={{ "--i": 2 } as React.CSSProperties}>{t("keepWriting")}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <HeaderLink onClick={onActivity}>{t("viewActivity")}</HeaderLink>
        <HeaderLink onClick={onGraph}>{t("viewGraph")}</HeaderLink>
      </div>
    </div>
  );
  if (!summary) {
    return (
      <header className="bb-brain-hero">
        <span className="bb-brain-hero__berry" aria-hidden="true" />
        {head}
        <div className="bb-rise mt-6 max-w-3xl" style={{ "--i": 3 } as React.CSSProperties}>{children}</div>
        <div className="mt-4 flex gap-2" aria-hidden="true">
          <span className="bb-skeleton h-7 w-36 !rounded-full" />
          <span className="bb-skeleton h-7 w-28 !rounded-full" />
          <span className="bb-skeleton h-7 w-40 !rounded-full" />
        </div>
      </header>
    );
  }
  const usingCloud = Boolean(summary.status.cloudProvider && summary.status.cloudProvider !== "local");
  const providerState = summary.status.cloudStatus;
  const providerStatus = usingCloud
    ? cloudStatusLabel(summary.status.cloudProvider, providerState)
    : "AI · Local";
  const providerTone = usingCloud
    ? providerState === "connected" ? "ok" : providerState === "failed" || providerState === "incomplete" ? "bad" : "muted"
    : summary.status.ollama === "online" ? "ok" : "muted";
  const workerOk = summary.status.worker === "running" || summary.status.worker === "online";
  return (
    <header className="bb-brain-hero">
      <span className="bb-brain-hero__berry" aria-hidden="true" />
      {head}
      <div className="bb-rise mt-6 max-w-3xl" style={{ "--i": 3 } as React.CSSProperties}>{children}</div>
      <ul className="bb-rise mt-4 flex flex-wrap items-center gap-2" style={{ "--i": 4 } as React.CSSProperties} aria-label="System status">
        <li className="bb-chip"><StatusBadge label={workerOk ? "Worker running" : `Worker ${summary.status.worker}`} status={workerOk ? "ok" : "bad"} /></li>
        <li className="bb-chip"><StatusBadge label={providerStatus} status={providerTone} /></li>
        <li className="bb-chip">{quantity(summary.status.activeJobs, "active job")} · {tf("queuedCount", { count: summary.status.pendingJobs.toLocaleString() })}</li>
        {summary.status.lastProcessingAt && <li className="bb-chip">{t("lastProcessing")} {formatTime(summary.status.lastProcessingAt)}</li>}
      </ul>
    </header>
  );
}

function HomeAskBar({
  value,
  onChange,
  onSubmit,
  onOpenWorkspace,
  hero = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onOpenWorkspace: () => void;
  hero?: boolean;
}) {
  return (
    <form
      className={`bb-ask-bar ${hero ? "bb-ask-bar--hero" : "mt-5"}`}
      aria-label="Ask your knowledge graph"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <Sparkles className="ml-1 size-5 shrink-0 text-accent-ink" aria-hidden="true" />
      <label htmlFor="home-ask" className="sr-only">Ask BerryBrain</label>
      <input
        id="home-ask"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 border-0 bg-transparent p-0 text-base text-foreground outline-none placeholder:text-muted"
        placeholder="Ask about your notes, concepts or connections…"
        autoComplete="off"
      />
      <VoicePromptButton value={value} onChange={onChange} />
      <button type="button" className="bb-icon-button hidden sm:inline-grid" aria-label="Open Ask workspace" title="Open Ask workspace" onClick={onOpenWorkspace}><ExternalLink className="size-4" /></button>
      <button type="submit" disabled={!value.trim()} className="bb-action bb-action--primary h-10 shrink-0 px-5 text-sm font-semibold">
        Ask
      </button>
    </form>
  );
}

function ComposeCard({ noNotes, value, disabled, onChange, onSubmit, onCreateEmpty, creating }: { noNotes: boolean; value: string; disabled: boolean; onChange: (value: string) => void; onSubmit: () => void; onCreateEmpty: () => void; creating: boolean }) {
  const canSubmit = Boolean(value.trim()) && !disabled;

  return (
    <div className="bb-card bb-brain-compose flex h-full flex-col p-5 sm:p-6">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <PenLine className="size-4 text-accent-ink" aria-hidden="true" />
        Quick note
      </h2>
      <textarea
        aria-label={t("quickNoteLabel")}
        className="min-h-36 w-full flex-1 resize-none bg-transparent text-[0.9375rem] leading-7 outline-none placeholder:text-muted-soft"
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
          <span className="tabular-nums">{tf("noteCharacterCount", { count: value.length, max: QUICK_NOTE_MAX_LENGTH })}</span>
          <span className="hidden items-center gap-1 sm:inline-flex"><kbd className="bb-kbd">Ctrl</kbd><kbd className="bb-kbd">Enter</kbd> creates the note</span>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button type="button" className="bb-action px-3 text-sm" disabled={disabled} onClick={onCreateEmpty}>
            {t("createEmptyDraft")}
          </button>
          <button
            type="button"
            className="bb-action bb-action--primary px-4 text-sm font-semibold"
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
          <div className="flex items-center gap-2 text-base font-semibold"><span className={`bb-dot ${running ? "bb-dot--live" : ""}`} style={{ color: STATUS_TONES[status] }} aria-hidden="true" />{AUTOPILOT_TITLES[status]}</div>
          <p className="mt-1 text-sm text-muted">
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
      <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
        <div><dt className="text-xs text-muted">{running ? t("currentStep") : "Next step"}</dt><dd className="mt-0.5 line-clamp-2">{summary.progress.currentStep}</dd></div>
        <div><dt className="text-xs text-muted">{t("lastResult")}</dt><dd className="mt-0.5 line-clamp-2">{summary.progress.lastResult}</dd></div>
      </dl>
      <span className="mt-auto flex items-center gap-1 pt-4 text-xs font-medium text-muted">{running ? t("clickForJobDetails") : "Open Monitor"} <ArrowRight className="size-3.5" aria-hidden="true" /></span>
    </button>
  );
}

const STATUS_TONES: Record<StatusKind, string> = {
  completed: "var(--color-success)", running: "var(--color-success)", queued: "var(--color-warning)",
  waiting_provider: "var(--color-warning)", offline: "var(--color-danger)", failed: "var(--color-danger)",
};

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
          <div className="mb-3 text-xs font-semibold text-muted">{t("doneRecently")}</div>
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
          <div className="mb-3 text-xs font-semibold text-muted">{t("autoQueue")}</div>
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

function Section({ title, children, className = "", elevated = false, action }: { title: string; children: ReactNode; className?: string; elevated?: boolean; action?: ReactNode }) {
  return (
    <section className={`${elevated ? "border-t-2 border-accent pt-4" : ""} ${className}`}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="bb-section-title">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function StatCard({ label, value, detail }: { label: string; value: number | string; detail?: string }) {
  return (
    <div className="bb-subcard h-full px-4 py-4 text-left">
      <div className="text-sm text-muted">{label}</div>
      <div className="mt-1 text-[1.75rem] font-semibold leading-none tabular-nums tracking-tight text-foreground">{typeof value === "number" ? <CountUp value={value} /> : value}</div>
      {detail && <div className="mt-2 truncate text-xs leading-5 text-muted" title={detail}>{detail}</div>}
    </div>
  );
}

function EmptyState({ title, text }: { title: string; text: string }) {
  return (
    <div className="bb-subcard flex items-center gap-4 p-5 text-sm">
      <AgentSprite agent="reader" state="idle" compact className="!h-12 !w-10 shrink-0" />
      <div>
        <div className="font-semibold text-foreground">{title}</div>
        <p className="mt-0.5 text-muted">{text}</p>
      </div>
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
      <span className="bb-dot" style={{ color }} aria-hidden="true" />
      {label}
    </span>
  );
}

function HeaderLink({ children, onClick, primary }: { children: ReactNode; onClick: () => void; primary?: boolean }) {
  const cls = primary
    ? "bb-action bb-action--primary px-3.5 text-sm font-semibold"
    : "bb-action px-3.5 text-sm";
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
  const date = serverDate(value);
  if (!date) return "";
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
