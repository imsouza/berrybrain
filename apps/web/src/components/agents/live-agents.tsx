"use client";

import { useEffect, useRef, useState } from "react";
import { jobLabel } from "@/lib/job-labels";
import { readResource } from "@/lib/read-resource";
import { AgentSprite, type AgentState } from "./agent-sprite";

type AgentJob = {
  id: number;
  type: string;
  noteTitle: string;
  notePath: string;
  stage: string;
  provider: string;
  model: string;
  elapsedSeconds: number;
};

type LiveAgent = {
  id: string;
  name: string;
  role: string;
  state: AgentState;
  jobs: AgentJob[];
  queued: number;
  completedLastDay: number;
  failedLastDay: number;
  lastCompletedAt: string | null;
};

type Snapshot = {
  agents: LiveAgent[];
  worker: { online: boolean; lastHeartbeatAt: string | null };
  working: number;
  queued: number;
};

const BUSY_INTERVAL_MS = 3_000;
const QUIET_INTERVAL_MS = 10_000;
const FINISHED_MS = 2_400;

/** Reads the agents while the page is visible: often when they work, rarely when not. */
function useLiveAgents(apiUrl: string) {
  const [snapshot, setSnapshot] = useState<{ value: Snapshot; readAt: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [finished, setFinished] = useState<Record<string, number>>({});
  const completedRef = useRef<Record<string, number>>({});

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let clearFinished = 0;
    const poll = async () => {
      window.clearTimeout(timer);
      let wait = QUIET_INTERVAL_MS;
      if (!document.hidden) {
        try {
          const value = await readResource<Snapshot>(`${apiUrl}/api/v1/agents/live`, 10_000);
          if (!Array.isArray(value.agents)) throw new Error("Unexpected answer");
          if (stopped) return;
          const before = completedRef.current;
          const done: Record<string, number> = {};
          for (const agent of value.agents) {
            const last = agent.lastCompletedAt ? Date.parse(agent.lastCompletedAt) : 0;
            if (before[agent.id] !== undefined && last > before[agent.id]) done[agent.id] = last;
            before[agent.id] = last;
          }
          if (Object.keys(done).length) {
            setFinished(done);
            window.clearTimeout(clearFinished);
            clearFinished = window.setTimeout(() => setFinished({}), FINISHED_MS);
          }
          setSnapshot({ value, readAt: Date.now() });
          setFailed(false);
          if (value.working || (value.worker.online && value.queued)) wait = BUSY_INTERVAL_MS;
        } catch {
          if (stopped) return;
          setFailed(true);
        }
      }
      if (!stopped) timer = window.setTimeout(poll, wait);
    };
    const visible = () => { if (!document.hidden) void poll(); };
    void poll();
    document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.clearTimeout(clearFinished);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [apiUrl]);

  return { snapshot, failed, finished };
}

/** The time of a job runs on the screen between two answers of the server. */
function useSeconds(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

export function LiveAgents({ apiUrl, onOpenNote }: { apiUrl: string; onOpenNote?: (path: string) => void }) {
  const { snapshot, failed, finished } = useLiveAgents(apiUrl);
  const working = snapshot?.value.working || 0;
  const now = useSeconds(working > 0);

  if (!snapshot) {
    return (
      <p className="bb-subcard p-4 text-xs text-muted" role={failed ? "alert" : "status"}>
        {failed ? "The agents could not be read. Trying again…" : "Looking for the agents…"}
      </p>
    );
  }
  const { agents, worker, queued } = snapshot.value;
  const passed = Math.max(0, Math.round((now - snapshot.readAt) / 1_000));
  return (
    <div data-testid="live-agents">
      <p className="mb-4 text-xs text-muted" role="status">
        {failed ? "Connection lost. This is the last known state." : summaryText(worker.online, working, queued)}
      </p>
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {agents.map((agent) => {
          const job = agent.jobs[0];
          const done = finished[agent.id];
          const seconds = job ? job.elapsedSeconds + passed : 0;
          return (
            <li
              key={agent.id}
              className={`bb-agent bb-subcard flex min-w-0 flex-col ${agent.state === "working" ? "bb-agent--working" : ""}`}
              data-agent={agent.id}
              data-state={agent.state}
            >
              <div className="bb-agent-stage" title={agent.role}>
                <AgentSprite agent={agent.id} state={agent.state} className={done ? "bb-sprite--finished" : ""} />
                {done && <span key={done} className="bb-agent-done" aria-hidden="true">Done</span>}
              </div>
              <div className="min-w-0 flex-1 p-3">
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                  <h3 className="max-w-full truncate text-xs font-semibold text-foreground">{agent.name}</h3>
                  <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted">
                    <span className="size-1.5 rounded-full" style={{ background: STATE_COLORS[agent.state] }} aria-hidden="true" />
                    {STATE_LABELS[agent.state]}
                  </span>
                </div>
                {job ? (
                  <>
                    <p className="mt-1.5 truncate text-xs text-foreground">{jobLabel(job.type)}</p>
                    <JobNote job={job} onOpenNote={onOpenNote} />
                    <p className="mt-1 truncate text-[11px] tabular-nums text-muted">
                      {formatSeconds(seconds)} · {stageText(job)}
                      {agent.jobs.length > 1 ? ` · +${agent.jobs.length - 1} more` : ""}
                    </p>
                  </>
                ) : (
                  <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-muted">{quietText(agent)}</p>
                )}
                <p className="mt-1.5 text-[11px] tabular-nums text-muted-soft">
                  {agent.queued > 0 && <>{agent.queued.toLocaleString()} in queue · </>}
                  {agent.completedLastDay.toLocaleString()} done in 24 h
                  {agent.failedLastDay > 0 && <span className="text-danger"> · {agent.failedLastDay.toLocaleString()} failed</span>}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function JobNote({ job, onOpenNote }: { job: AgentJob; onOpenNote?: (path: string) => void }) {
  const name = job.noteTitle || job.notePath.split("/").pop()?.replace(/\.md$/, "") || "Whole knowledge base";
  if (!job.notePath || !onOpenNote) return <p className="mt-0.5 truncate text-[11px] text-muted" title={name}>{name}</p>;
  return (
    <button type="button" className="mt-0.5 block max-w-full truncate text-left text-[11px] text-muted underline decoration-border underline-offset-2 hover:text-foreground"
      title={`Open ${name}`} onClick={() => onOpenNote(job.notePath)}>
      {name}
    </button>
  );
}

const STATE_LABELS: Record<AgentState, string> = {
  working: "Working", waiting: "Next up", paused: "Paused", idle: "Resting", offline: "Offline",
};

const STATE_COLORS: Record<AgentState, string> = {
  working: "var(--color-success)",
  waiting: "var(--color-warning)",
  paused: "var(--color-warning)",
  idle: "var(--color-muted-faint)",
  offline: "var(--color-danger)",
};

const STAGES: Record<string, string> = {
  claimed: "starting",
  payload_validating: "starting",
  dependencies_checking: "starting",
  context_loading: "reading the context",
  provider_resolving: "choosing the model",
  response_validating: "checking the answer",
  artifact_persisting: "saving",
  judge_evaluating: "checking the evidence",
};

function stageText(job: AgentJob) {
  if (job.stage === "model_calling") return job.model ? `asking ${job.model.split("/").pop()}` : "asking the model";
  return STAGES[job.stage] || "working";
}

function quietText(agent: LiveAgent) {
  if (agent.state === "waiting") return "Waits for its turn in the queue.";
  if (agent.state === "paused") return "Waits for the computer that runs the local AI.";
  return agent.role;
}

function summaryText(online: boolean, working: number, queued: number) {
  if (!online) return queued
    ? `The Worker is offline. ${queued.toLocaleString()} ${queued === 1 ? "job waits" : "jobs wait"} for it.`
    : "The Worker is offline, so no agent can work.";
  const queue = queued ? ` · ${queued.toLocaleString()} in queue` : "";
  if (!working) return queued ? `No job is running right now${queue}` : "All done. The agents wait for your next change.";
  return `${working.toLocaleString()} ${working === 1 ? "job" : "jobs"} running now${queue}`;
}

function formatSeconds(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
