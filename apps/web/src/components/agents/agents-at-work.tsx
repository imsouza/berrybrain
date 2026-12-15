"use client";

import { AgentSprite } from "./agent-sprite";
import { type LiveAgent, openAgent, stageText, useAgents } from "./agents-store";

/** The agents that work now: on one note when a path is given, otherwise on anything. */
export function workingAgents(agents: LiveAgent[], notePath?: string | null) {
  return agents.filter((agent) =>
    agent.state === "working" && (!notePath || agent.jobs.some((job) => job.notePath === notePath)),
  );
}

/**
 * The berries at work, small, where the work shows: beside a note, over the graph,
 * on the activity page. Each one opens what it is doing.
 */
export function AgentsAtWork({
  apiUrl,
  notePath,
  limit = 4,
  label,
  className = "",
}: {
  apiUrl: string;
  notePath?: string | null;
  limit?: number;
  /** Words after the berries, such as "on this note". */
  label?: string;
  className?: string;
}) {
  const { snapshot } = useAgents(apiUrl);
  const busy = workingAgents(snapshot?.agents ?? [], notePath);
  if (!busy.length) return null;
  return (
    <span className={`bb-at-work ${className}`}>
      <span className="bb-at-work__row">
        {busy.slice(0, limit).map((agent) => {
          const job = agent.jobs.find((item) => !notePath || item.notePath === notePath) ?? agent.jobs[0];
          const doing = job ? `${job.noteTitle ? `${job.noteTitle}: ` : ""}${stageText(job)}` : "working";
          return (
            <button
              key={agent.id}
              type="button"
              className="bb-at-work__agent"
              onClick={() => openAgent(agent.id)}
              title={`${agent.name} · ${doing}`}
              aria-label={`${agent.name} is working: ${doing}. Show details`}
            >
              <AgentSprite agent={agent.id} state="working" compact />
            </button>
          );
        })}
        {busy.length > limit && <span className="bb-at-work__more">+{busy.length - limit}</span>}
      </span>
      {label && (
        <span className="truncate">
          {busy.length === 1 ? busy[0].name : `${busy.length} agents`} {label}
        </span>
      )}
    </span>
  );
}
