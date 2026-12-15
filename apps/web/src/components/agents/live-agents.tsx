"use client";

import { jobLabel } from "@/lib/job-labels";
import { AgentSprite } from "./agent-sprite";
import {
  STATE_LABELS, STATE_TONES, formatSeconds, openAgent, quietText, stageText, summaryText,
  useAgents, useNow,
} from "./agents-store";

/** The eight agents as cards. A click opens everything one of them does. */
export function LiveAgents({ apiUrl }: { apiUrl: string }) {
  const { snapshot, failed, finished, readAt } = useAgents(apiUrl);
  const working = snapshot?.working || 0;
  const now = useNow(working > 0);

  if (!snapshot) {
    return (
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" role={failed ? "alert" : "status"} aria-label={failed ? "The agents could not be read" : "Looking for the agents"}>
        {failed
          ? <p className="bb-subcard col-span-full p-4 text-sm text-muted">The agents could not be read. Trying again…</p>
          : Array.from({ length: 8 }, (_, index) => <div key={index} className="bb-skeleton h-[12.5rem] rounded-[var(--radius-card)]" />)}
      </div>
    );
  }
  const { agents, worker, queued } = snapshot;
  const passed = now ? Math.max(0, Math.round((now - readAt) / 1_000)) : 0;
  return (
    <div data-testid="live-agents">
      <p className="mb-4 flex items-center gap-2 text-sm text-muted" role="status">
        <span className={`bb-dot ${working ? "bb-dot--live" : ""}`} style={{ color: failed ? "var(--color-danger)" : working ? "var(--color-success)" : "var(--color-muted-faint)" }} aria-hidden="true" />
        {failed ? "Connection lost. This is the last known state." : summaryText(worker.online, working, queued)}
      </p>
      <ul className="bb-stagger grid grid-cols-2 gap-3 md:grid-cols-4">
        {agents.map((agent) => {
          const job = agent.jobs[0];
          const done = finished[agent.id];
          const seconds = job ? job.elapsedSeconds + passed : 0;
          return (
            <li key={agent.id}>
              <button
                type="button"
                className={`bb-agent ${agent.state === "working" ? "bb-agent--working" : ""}`}
                data-agent={agent.id}
                data-state={agent.state}
                aria-label={`${agent.name}: ${STATE_LABELS[agent.state]}. Show details`}
                onClick={() => openAgent(agent.id)}
              >
                <span className="bb-agent-stage">
                  <AgentSprite agent={agent.id} state={agent.state} celebrate={Boolean(done)} />
                  {done && <span key={done} className="bb-agent-done" aria-hidden="true">Done</span>}
                  {agent.queued > 0 && <span className="bb-agent-queue" title={`${agent.queued} in queue`}>{agent.queued.toLocaleString()}</span>}
                </span>
                <span className="bb-agent-text">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-foreground">{agent.name}</span>
                    <span className="flex shrink-0 items-center gap-1.5 text-2xs text-muted">
                      <span className="bb-dot" style={{ color: STATE_TONES[agent.state] }} aria-hidden="true" />
                      {STATE_LABELS[agent.state]}
                    </span>
                  </span>
                  {job ? (
                    <>
                      <span className="mt-1 block truncate text-xs text-foreground">{jobLabel(job.type)}</span>
                      <span className="block truncate text-xs text-muted">{noteName(job)}</span>
                      <span className="mt-auto block truncate pt-1 text-2xs tabular-nums text-muted">
                        {formatSeconds(seconds)} · {stageText(job)}{agent.jobs.length > 1 ? ` · +${agent.jobs.length - 1}` : ""}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="mt-1 line-clamp-2 text-xs leading-5 text-muted">{quietText(agent)}</span>
                      <span className="mt-auto block pt-1 text-2xs tabular-nums text-muted-soft">
                        {agent.completedLastDay.toLocaleString()} done in 24 h
                        {agent.failedLastDay > 0 && <span className="text-danger"> · {agent.failedLastDay.toLocaleString()} failed</span>}
                      </span>
                    </>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function noteName(job: { noteTitle: string; notePath: string | null }) {
  return job.noteTitle || job.notePath?.split("/").pop()?.replace(/\.md$/, "") || "Whole knowledge base";
}
