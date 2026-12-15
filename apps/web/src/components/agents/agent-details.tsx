"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, CircleSlash, Clock3, Cpu, ExternalLink } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { timeAgo } from "@/lib/dates";
import { jobLabel } from "@/lib/job-labels";
import { lightModeActive } from "@/lib/performance-mode";
import { readResource } from "@/lib/read-resource";
import { AGENT_LOOKS, AgentSprite } from "./agent-sprite";
import {
  STATE_LABELS, STATE_TONES, STEPS, formatSeconds, openAgent, quietText, stepIndex, useAgents, useNow,
  useOpenedAgent, type AgentJob, type LiveAgent,
} from "./agents-store";
import { noteName } from "./live-agents";

export type AgentRun = {
  id: number;
  agent: string;
  type: string;
  status: string;
  noteId: number | null;
  noteTitle: string;
  notePath: string | null;
  stage: string;
  provider: string;
  model: string;
  createdAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  error: string;
};

type Details = LiveAgent & {
  jobTypes: string[];
  queue: { id: number; type: string; noteTitle: string; notePath: string | null; createdAt: string | null }[];
  recent: AgentRun[];
  lastDay: {
    completed: number;
    failed: number;
    medianSeconds: number | null;
    byType: Record<string, number>;
    models: { provider: string; model: string; runs: number }[];
  };
};

/** The window with everything one agent does. It opens from any agent on any screen. */
export function AgentDetailsHost({ apiUrl, onOpenNote }: { apiUrl: string; onOpenNote: (path: string) => void }) {
  const opened = useOpenedAgent();
  if (!opened) return null;
  return <AgentDetails key={opened} apiUrl={apiUrl} agentId={opened} onOpenNote={onOpenNote} onClose={() => openAgent(null)} />;
}

function AgentDetails({ apiUrl, agentId, onOpenNote, onClose }: {
  apiUrl: string; agentId: string; onOpenNote: (path: string) => void; onClose: () => void;
}) {
  const live = useAgents(apiUrl);
  const [details, setDetails] = useState<Details | null>(null);
  const [failed, setFailed] = useState(false);
  // The cards of the agents update every few seconds: the window follows them.
  const agent = live.snapshot?.agents.find((item) => item.id === agentId) || details;
  const working = agent?.state === "working";
  const now = useNow(Boolean(working));

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const read = async () => {
      try {
        const value = await readResource<Details>(`${apiUrl}/api/v1/agents/${encodeURIComponent(agentId)}`, 10_000);
        if (stopped) return;
        // An answer of another shape (an old server, a proxy page) is a failure, not a broken window.
        if (!isDetails(value)) throw new Error("Unexpected agent details.");
        setDetails(value);
        setFailed(false);
      } catch {
        if (!stopped) setFailed(true);
      }
      if (!stopped) timer = window.setTimeout(read, (working ? 4_000 : 12_000) * (lightModeActive() ? 3 : 1));
    };
    void read();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [apiUrl, agentId, working]);

  const open = (path: string | null) => {
    if (!path) return;
    onClose();
    onOpenNote(path);
  };
  const passed = now && live.readAt ? Math.max(0, Math.round((now - live.readAt) / 1_000)) : 0;
  const jobs = agent?.jobs || [];
  return (
    <Dialog
      size="lg"
      testId="agent-details"
      label={agent ? `${agent.name}, details` : "Agent details"}
      title={agent ? (
        <span className="flex items-center gap-3">
          <span>{agent.name}</span>
          <span className="bb-chip" style={{ "--chip": STATE_TONES[agent.state] } as React.CSSProperties}>
            <span className={`bb-dot ${working ? "bb-dot--live" : ""}`} style={{ color: STATE_TONES[agent.state] }} aria-hidden="true" />
            {STATE_LABELS[agent.state]}
          </span>
        </span>
      ) : "Agent"}
      description={agent?.role}
      onClose={onClose}
      bodyClassName="space-y-6"
    >
      <div className="bb-agent-hero" data-agent={agentId} style={{ "--agent": AGENT_LOOKS[agentId]?.inks.b || "var(--color-accent)" } as React.CSSProperties}>
        <AgentSprite agent={agentId} state={agent?.state || "idle"} />
        <dl className="grid flex-1 grid-cols-3 gap-2 text-center">
          <Figure label="Done in 24 h" value={details ? details.lastDay.completed.toLocaleString() : "…"} />
          <Figure label="Failed in 24 h" value={details ? details.lastDay.failed.toLocaleString() : "…"} tone={details?.lastDay.failed ? "danger" : undefined} />
          <Figure label="Usual time" value={details?.lastDay.medianSeconds != null ? formatSeconds(details.lastDay.medianSeconds) : "—"} />
        </dl>
      </div>

      <section aria-labelledby="agent-now">
        <h3 id="agent-now" className="bb-section-title mb-3">Now</h3>
        {jobs.length ? (
          <ul className="space-y-3">
            {jobs.map((job) => <CurrentJob key={job.id} job={job} seconds={job.elapsedSeconds + passed} onOpen={open} />)}
          </ul>
        ) : (
          <p className="bb-subcard p-4 text-sm text-muted">{agent ? quietText(agent) : "Reading the agent…"}</p>
        )}
      </section>

      {details && details.queue.length > 0 && (
        <section aria-labelledby="agent-queue">
          <h3 id="agent-queue" className="bb-section-title mb-3">
            Next in line <span className="ml-1 text-sm font-normal text-muted tabular-nums">{details.queued.toLocaleString()}</span>
          </h3>
          <ol className="bb-subcard divide-y divide-border">
            {details.queue.map((item, index) => (
              <li key={item.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="w-5 shrink-0 text-right text-2xs tabular-nums text-muted-soft">{index + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{jobLabel(item.type)}</span>
                  <NoteLink title={noteName(item)} path={item.notePath} onOpen={open} />
                </span>
                <span className="shrink-0 text-2xs tabular-nums text-muted" title="Waiting since">{timeAgo(item.createdAt)}</span>
              </li>
            ))}
          </ol>
          {details.queued > details.queue.length && (
            <p className="mt-2 text-xs text-muted">and {(details.queued - details.queue.length).toLocaleString()} more.</p>
          )}
        </section>
      )}

      {details && (Object.keys(details.lastDay.byType).length > 0 || details.lastDay.models.length > 0) && (
        <section aria-labelledby="agent-day" className="grid gap-4 sm:grid-cols-2">
          <div>
            <h3 id="agent-day" className="bb-section-title mb-3">Jobs in 24 h</h3>
            <ul className="space-y-2">
              {Object.entries(details.lastDay.byType).map(([type, count]) => {
                const most = Math.max(...Object.values(details.lastDay.byType));
                return (
                  <li key={type} className="text-sm">
                    <span className="flex justify-between gap-2"><span className="truncate">{jobLabel(type)}</span><span className="tabular-nums text-muted">{count.toLocaleString()}</span></span>
                    <span className="mt-1 block h-1.5 rounded-full bg-surface"><span className="bb-bar block h-full rounded-full" style={{ background: AGENT_LOOKS[agentId]?.inks.b || "var(--color-accent)", width: `${Math.max(4, (count / most) * 100)}%` }} /></span>
                  </li>
                );
              })}
            </ul>
          </div>
          <div>
            <h3 className="bb-section-title mb-3">Models it used</h3>
            {details.lastDay.models.length ? (
              <ul className="space-y-2">
                {details.lastDay.models.map((item) => (
                  <li key={`${item.provider}/${item.model}`} className="flex items-center gap-2 text-sm">
                    <Cpu className="size-4 shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate" title={`${item.provider} · ${item.model}`}>{item.model}</span>
                    <span className="text-2xs text-muted">{item.provider}</span>
                    <span className="w-10 text-right tabular-nums text-muted">{item.runs.toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted">No model call in 24 h. Some jobs of this agent need no model.</p>}
          </div>
        </section>
      )}

      <section aria-labelledby="agent-recent">
        <h3 id="agent-recent" className="bb-section-title mb-3">Recent work</h3>
        {details ? details.recent.length ? (
          <ul className="bb-subcard divide-y divide-border">
            {details.recent.map((run) => <RecentRun key={run.id} run={run} onOpen={open} />)}
          </ul>
        ) : <p className="bb-subcard p-4 text-sm text-muted">This agent has not finished a job yet.</p>
          : failed ? <p className="bb-subcard p-4 text-sm text-danger" role="alert">The history could not be read. Trying again…</p>
            : <div className="bb-skeleton h-40 rounded-[var(--radius-card)]" />}
      </section>
    </Dialog>
  );
}

function Figure({ label, value, tone }: { label: string; value: string; tone?: "danger" }) {
  return (
    <div className="rounded-[var(--radius-control)] bg-panel px-2 py-2.5 shadow-[0_1px_2px_rgb(29_27_24/0.06)]">
      <dd className={`text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : "text-foreground"}`}>{value}</dd>
      <dt className="text-2xs text-muted">{label}</dt>
    </div>
  );
}

function CurrentJob({ job, seconds, onOpen }: { job: AgentJob; seconds: number; onOpen: (path: string | null) => void }) {
  const current = stepIndex(job.stage);
  return (
    <li className="bb-subcard p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-sm font-semibold">{jobLabel(job.type)}</span>
        <span className="text-xs tabular-nums text-muted"><Clock3 className="mr-1 inline size-3.5 align-[-2px]" aria-hidden="true" />{formatSeconds(seconds)}</span>
      </div>
      <NoteLink title={noteName(job)} path={job.notePath} onOpen={onOpen} />
      <ol className="bb-steps mt-3" aria-label="Steps of this job">
        {STEPS.map((step, index) => {
          const state = current < 0 ? "todo" : index < current ? "done" : index === current ? "now" : "todo";
          return (
            <li key={step.id} className="bb-step" data-state={state} aria-current={state === "now" ? "step" : undefined}>
              <span className="bb-step__bar" aria-hidden="true" />
              <span className="bb-step__label">{step.id === "ask" && job.model && state === "now" ? `Asking ${job.model.split("/").pop()}` : step.label}</span>
            </li>
          );
        })}
      </ol>
      {job.model && (
        <p className="mt-2 text-2xs text-muted">Model: {job.model}{job.provider ? ` · ${job.provider}` : ""}</p>
      )}
    </li>
  );
}

const RUN_ICONS = {
  completed: { icon: Check, tone: "text-success", label: "Done" },
  failed: { icon: AlertTriangle, tone: "text-danger", label: "Failed" },
  dead_letter: { icon: CircleSlash, tone: "text-danger", label: "Gave up" },
} as const;

function RecentRun({ run, onOpen }: { run: AgentRun; onOpen: (path: string | null) => void }) {
  const look = RUN_ICONS[run.status as keyof typeof RUN_ICONS] || RUN_ICONS.completed;
  const Icon = look.icon;
  return (
    <li className="flex gap-3 px-4 py-2.5 text-sm">
      <Icon className={`mt-0.5 size-4 shrink-0 ${look.tone}`} aria-label={look.label} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="truncate">{jobLabel(run.type)}</span>
          <span className="shrink-0 text-2xs tabular-nums text-muted">
            {run.durationMs != null ? `${formatSeconds(run.durationMs / 1_000)} · ` : ""}{timeAgo(run.finishedAt || run.startedAt)}
          </span>
        </span>
        <NoteLink title={noteName({ noteTitle: run.noteTitle, notePath: run.notePath || "" })} path={run.notePath} onOpen={onOpen} />
        {run.error && <span className="mt-1 block text-xs leading-5 text-danger">{run.error}</span>}
      </span>
    </li>
  );
}

function isDetails(value: unknown): value is Details {
  const item = value as Partial<Details> | null;
  return Boolean(item && item.lastDay && typeof item.lastDay === "object" && Array.isArray(item.queue) && Array.isArray(item.recent));
}

function NoteLink({ title, path, onOpen }: { title: string; path: string | null; onOpen: (path: string | null) => void }) {
  if (!path) return <span className="block truncate text-xs text-muted">{title}</span>;
  return (
    <button type="button" className="group flex max-w-full items-center gap-1 text-left text-xs text-muted hover:text-foreground" onClick={() => onOpen(path)} title={`Open ${title}`}>
      <span className="truncate underline decoration-border underline-offset-2 group-hover:decoration-current">{title}</span>
      <ExternalLink className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
    </button>
  );
}
