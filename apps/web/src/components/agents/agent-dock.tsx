"use client";

import { AgentSprite } from "./agent-sprite";
import { STATE_LABELS, openAgent, useAgents } from "./agents-store";

/** The agents in a row under the navigation: who works now is visible on every screen. */
export function AgentDock({ apiUrl, onOpenMonitor }: { apiUrl: string; onOpenMonitor: () => void }) {
  const { snapshot, failed, finished } = useAgents(apiUrl);
  if (!snapshot) return null;
  const working = snapshot.agents.filter((agent) => agent.state === "working");
  const offline = !snapshot.worker.online;
  return (
    <section className="bb-dock mx-3 mb-3" aria-label="Agents">
      <ul className="bb-dock__row">
        {snapshot.agents.map((agent) => (
          <li key={agent.id}>
            <button
              type="button"
              className="bb-dock__agent"
              data-state={agent.state}
              title={`${agent.name}: ${STATE_LABELS[agent.state]}${agent.jobs[0] ? ` · ${agent.jobs[0].noteTitle || ""}` : ""}`}
              aria-label={`${agent.name}, ${STATE_LABELS[agent.state]}. Show details`}
              onClick={() => openAgent(agent.id)}
            >
              <AgentSprite agent={agent.id} state={agent.state} compact celebrate={Boolean(finished[agent.id])} />
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="bb-dock__status" onClick={onOpenMonitor} title="See the work live in Monitor">
        <span className={`bb-dot ${working.length ? "bb-dot--live" : ""}`} style={{ color: failed || offline ? "var(--color-danger)" : working.length ? "var(--color-success)" : undefined }} aria-hidden="true" />
        <span className="truncate">
          {failed ? "Connection lost" : offline ? "Worker offline" : working.length
            ? `${working.length} working${snapshot.queued ? ` · ${snapshot.queued.toLocaleString()} queued` : ""}`
            : snapshot.queued ? `${snapshot.queued.toLocaleString()} queued` : "All agents resting"}
        </span>
        <span className="ml-auto shrink-0 text-muted-soft" aria-hidden="true">Live →</span>
      </button>
    </section>
  );
}
