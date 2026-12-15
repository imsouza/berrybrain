"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Clock3 } from "lucide-react";
import { clockTime, serverTime, timeAgo } from "@/lib/dates";
import { jobLabel } from "@/lib/job-labels";
import { lightModeActive } from "@/lib/performance-mode";
import { readResource } from "@/lib/read-resource";
import { AGENT_LOOKS, AgentSprite } from "./agent-sprite";
import type { AgentRun } from "./agent-details";
import { STATE_LABELS, formatSeconds, openAgent, stageText, useAgents, useNow } from "./agents-store";
import { noteName } from "./live-agents";

/*
 * The work of the agents as a commit graph: one lane for each agent, one row for each
 * job, newest on top. A curve joins two jobs of the same note, so the path of a note
 * from agent to agent is visible, as the branches of a repository.
 */

type RunsPayload = {
  now: string;
  agents: { id: string; name: string; role: string }[];
  runs: AgentRun[];
};

const WINDOWS = [
  { minutes: 15, label: "15 min" },
  { minutes: 60, label: "1 hour" },
  { minutes: 360, label: "6 hours" },
  { minutes: 1440, label: "24 hours" },
] as const;

const ROW = 44;
const FAILED = new Set(["failed", "dead_letter"]);
const RUNNING = new Set(["running", "cancel_requested"]);

const narrowQuery = "(max-width: 640px)";
function useNarrow() {
  return useSyncExternalStore(
    (listener) => {
      const query = window.matchMedia(narrowQuery);
      query.addEventListener("change", listener);
      return () => query.removeEventListener("change", listener);
    },
    () => window.matchMedia(narrowQuery).matches,
    () => false,
  );
}

const colorOf = (agent: string) => AGENT_LOOKS[agent]?.inks.b || "var(--color-accent)";

export function AgentLanes({ apiUrl, onOpenNote }: { apiUrl: string; onOpenNote?: (path: string) => void }) {
  const [minutes, setMinutes] = useState<number>(60);
  const [data, setData] = useState<RunsPayload | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const live = useAgents(apiUrl);
  const narrow = useNarrow();
  const seen = useRef<Set<number> | null>(null);
  const reading = useRef(false);
  const [held, setHeld] = useState(false);
  const [fresh, setFresh] = useState<Set<number>>(new Set());
  const anyRunning = Boolean(data?.runs.some((run) => RUNNING.has(run.status)));
  const now = useNow(anyRunning);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    seen.current = null;
    const read = async () => {
      window.clearTimeout(timer);
      let busy = false;
      if (!document.hidden) {
        try {
          const value = await readResource<RunsPayload>(`${apiUrl}/api/v1/agents/runs?minutes=${minutes}&limit=150`, 10_000);
          if (stopped) return;
          // A row must not move under the pointer: new jobs wait until the person looks away.
          setHeld(reading.current);
          if (reading.current) { timer = window.setTimeout(read, 1_500); return; }
          // Rows that arrive after the first answer come in with a short movement.
          const ids = value.runs.map((run) => run.id);
          setFresh(seen.current ? new Set(ids.filter((id) => !seen.current!.has(id))) : new Set());
          seen.current = new Set(ids);
          setData(value);
          setFailed(false);
          busy = value.runs.some((run) => RUNNING.has(run.status));
        } catch {
          if (!stopped) setFailed(true);
        }
      }
      if (!stopped) timer = window.setTimeout(read, (busy ? 4_000 : 10_000) * (lightModeActive() ? 3 : 1));
    };
    const visible = () => { if (!document.hidden) void read(); };
    void read();
    document.addEventListener("visibilitychange", visible);
    return () => { stopped = true; window.clearTimeout(timer); document.removeEventListener("visibilitychange", visible); };
  }, [apiUrl, minutes]);

  // The same array between two renders, so the memos below run only when the data changes.
  const runs = useMemo(() => data?.runs ?? [], [data]);
  const agents = useMemo(() => {
    const all = data?.agents ?? live.snapshot?.agents.map(({ id, name, role }) => ({ id, name, role })) ?? [];
    if (!narrow) return all;
    // A phone has no room for eight lanes: it shows the agents that worked.
    const active = new Set(runs.map((run) => run.agent));
    const some = all.filter((agent) => active.has(agent.id));
    return some.length ? some : all;
  }, [data, live.snapshot, narrow, runs]);
  const lane = narrow ? 28 : 40;
  const laneOf = useMemo(() => new Map(agents.map((agent, index) => [agent.id, index])), [agents]);
  const x = (agent: string) => (laneOf.get(agent) ?? 0) * lane + lane / 2;
  const y = (row: number) => row * ROW + ROW / 2;

  // The older job of the same note, for each job: the curve goes from it to this one.
  const previous = useMemo(() => {
    const link = new Map<number, number>();
    runs.forEach((run, row) => {
      if (!run.noteId) return;
      const older = runs.findIndex((other, index) => index > row && other.noteId === run.noteId);
      if (older >= 0) link.set(row, older);
    });
    return link;
  }, [runs]);

  const focus = hovered ?? selected;
  const focusNote = focus != null ? runs.find((run) => run.id === focus)?.noteId ?? null : null;
  const inFocus = (run: AgentRun) => focus == null || run.id === focus || (focusNote != null && run.noteId === focusNote);
  const chosen = runs.find((run) => run.id === selected) || null;
  const states = new Map(live.snapshot?.agents.map((agent) => [agent.id, agent.state]) ?? []);
  const nowMs = now || (data ? serverTime(data.now) : 0);
  const width = agents.length * lane;
  const height = Math.max(runs.length, 1) * ROW;

  return (
    <div className="bb-lanes" data-testid="agent-lanes">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted" role="status">
          <span className={`bb-dot ${anyRunning ? "bb-dot--live" : ""}`} style={{ color: failed ? "var(--color-danger)" : anyRunning ? "var(--color-success)" : undefined }} aria-hidden="true" />
          {failed ? "Connection lost. This is the last known state."
            : !data ? "Reading the work of the agents…"
              : runs.length ? `${runs.length.toLocaleString()} ${runs.length === 1 ? "job" : "jobs"} in the last ${WINDOWS.find((item) => item.minutes === minutes)?.label}`
                : `No agent worked in the last ${WINDOWS.find((item) => item.minutes === minutes)?.label}.`}
          {held && <span className="bb-chip !min-h-0 text-2xs">Paused while you point at the list</span>}
        </p>
        <div className="bb-segmented" role="group" aria-label="Time window">
          {WINDOWS.map((item) => (
            <button key={item.minutes} type="button" aria-pressed={minutes === item.minutes} onClick={() => { setMinutes(item.minutes); setSelected(null); }}>{item.label}</button>
          ))}
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 overflow-clip rounded-[var(--radius-card)] border border-border bg-panel">
          {/* The agents on top of their lanes, as the heads of the branches. */}
          <div className="bb-lanes__head" style={{ gridTemplateColumns: `${width}px minmax(0, 1fr)` }}>
            <div className="flex">
              {agents.map((agent) => (
                <button key={agent.id} type="button" className="bb-lanes__agent" style={{ width: lane, "--agent": colorOf(agent.id) } as React.CSSProperties}
                  title={`${agent.name}: ${STATE_LABELS[states.get(agent.id) || "idle"]}`} aria-label={`${agent.name}, show details`} onClick={() => openAgent(agent.id)}>
                  <AgentSprite agent={agent.id} state={states.get(agent.id) || "idle"} compact />
                </button>
              ))}
            </div>
            <div className="flex min-w-0 items-end justify-between gap-3 px-3 pb-2 text-2xs text-muted">
              <span>Job and note</span>
              <span className="hidden sm:inline">Time</span>
            </div>
          </div>

          {runs.length === 0 ? (
            <div className="relative" style={{ minHeight: 160 }}>
              <svg className="absolute left-0 top-0" width={width} height={160} aria-hidden="true">
                {agents.map((agent) => <line key={agent.id} x1={x(agent.id)} x2={x(agent.id)} y1={0} y2={160} stroke={colorOf(agent.id)} strokeOpacity={0.18} strokeWidth={2} strokeDasharray="2 5" />)}
              </svg>
              <p className="py-14 text-sm text-muted" style={{ paddingLeft: width + 12 }}>
                {data ? "Change a note or wait for the queue: each job appears here as it starts." : "…"}
              </p>
            </div>
          ) : (
            <div className="relative">
              <svg className="bb-lanes__graph absolute left-0 top-0" width={width} height={height} aria-hidden="true">
                {agents.map((agent) => <line key={agent.id} x1={x(agent.id)} x2={x(agent.id)} y1={0} y2={height} stroke={colorOf(agent.id)} strokeOpacity={0.16} strokeWidth={2} />)}
                {/* The lane of an agent is solid between two of its jobs. */}
                {agents.map((agent) => {
                  const rows = runs.flatMap((run, row) => (run.agent === agent.id ? [row] : []));
                  return rows.slice(1).map((row, index) => (
                    <line key={`${agent.id}-${row}`} x1={x(agent.id)} x2={x(agent.id)} y1={y(rows[index])} y2={y(row)}
                      stroke={colorOf(agent.id)} strokeWidth={2.5} strokeLinecap="round"
                      opacity={focus == null || (inFocus(runs[row]) && inFocus(runs[rows[index]])) ? 0.7 : 0.15} />
                  ));
                })}
                {[...previous].map(([row, older]) => {
                  const from = runs[older];
                  const to = runs[row];
                  if (from.agent === to.agent) return null;
                  const [x1, y1, x2, y2] = [x(from.agent), y(older), x(to.agent), y(row)];
                  // As a branch that merges: a short curve to the lane of the next agent, then up in it.
                  const turn = Math.max(y2, y1 - ROW);
                  return (
                    <path key={`${row}-${older}`} d={`M ${x1} ${y1} C ${x1} ${y1 - (y1 - turn) * 0.6}, ${x2} ${y1 - (y1 - turn) * 0.4}, ${x2} ${turn} L ${x2} ${y2}`}
                      fill="none" stroke={colorOf(to.agent)} strokeWidth={2} strokeLinecap="round"
                      className="bb-lanes__curve" opacity={focus == null ? 0.5 : inFocus(to) ? 0.95 : 0.08} />
                  );
                })}
                {runs.map((run, row) => {
                  const color = colorOf(run.agent);
                  const cx = x(run.agent);
                  const cy = y(row);
                  const dim = !inFocus(run);
                  return (
                    <g key={run.id} opacity={dim ? 0.25 : 1} className={fresh.has(run.id) ? "bb-lanes__new" : undefined}>
                      {RUNNING.has(run.status) ? (
                        <>
                          <circle cx={cx} cy={cy} r={7} fill={color} className="bb-lanes__ping" />
                          <circle cx={cx} cy={cy} r={6.5} fill="var(--color-panel)" stroke={color} strokeWidth={3} />
                          <circle cx={cx} cy={cy} r={2.5} fill={color} />
                        </>
                      ) : FAILED.has(run.status) ? (
                        <>
                          <circle cx={cx} cy={cy} r={6.5} fill="var(--color-panel)" stroke="var(--color-danger)" strokeWidth={2.5} />
                          <path d={`M ${cx - 2.5} ${cy - 2.5} L ${cx + 2.5} ${cy + 2.5} M ${cx + 2.5} ${cy - 2.5} L ${cx - 2.5} ${cy + 2.5}`} stroke="var(--color-danger)" strokeWidth={2} strokeLinecap="round" />
                        </>
                      ) : (
                        <circle cx={cx} cy={cy} r={6} fill={color} stroke="var(--color-panel)" strokeWidth={2} />
                      )}
                      {run.id === selected && <circle cx={cx} cy={cy} r={10.5} fill="none" stroke="var(--color-foreground)" strokeWidth={1.5} />}
                    </g>
                  );
                })}
              </svg>
              <ol aria-label="Jobs of the agents, newest first" onPointerEnter={() => { reading.current = true; }} onPointerLeave={() => { reading.current = false; }}>
                {runs.map((run) => {
                  const running = RUNNING.has(run.status);
                  const seconds = running && run.startedAt && nowMs ? (nowMs - serverTime(run.startedAt)) / 1_000 : (run.durationMs ?? 0) / 1_000;
                  const agent = agents.find((item) => item.id === run.agent);
                  return (
                    <li key={run.id} className={fresh.has(run.id) ? "bb-lanes__new" : undefined}>
                      <button
                        type="button"
                        className="bb-lanes__row"
                        style={{ height: ROW, paddingLeft: width + 12, "--agent": colorOf(run.agent) } as React.CSSProperties}
                        data-dim={!inFocus(run) || undefined}
                        aria-pressed={run.id === selected}
                        onClick={() => setSelected(run.id === selected ? null : run.id)}
                        onPointerEnter={() => setHovered(run.id)}
                        onPointerLeave={() => setHovered(null)}
                        onFocus={() => setHovered(run.id)}
                        onBlur={() => setHovered(null)}
                      >
                        <span className="bb-lanes__tag">{agent?.name || run.agent}</span>
                        <span className="min-w-0 flex-1 truncate">
                          <span className="text-foreground">{jobLabel(run.type)}</span>
                          <span className="text-muted"> · {noteName(run)}</span>
                        </span>
                        <span className={`hidden shrink-0 tabular-nums sm:inline ${FAILED.has(run.status) ? "text-danger" : running ? "text-foreground" : "text-muted"}`}>
                          {running ? `${formatSeconds(seconds)} · ${stageText(run)}` : FAILED.has(run.status) ? "failed" : formatSeconds(seconds)}
                        </span>
                        <span className="w-16 shrink-0 text-right text-2xs tabular-nums text-muted-soft">{running ? "now" : timeAgo(run.finishedAt || run.startedAt, nowMs || undefined)}</span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </div>

        <aside className="lg:sticky lg:top-0 lg:self-start" aria-live="polite">
          {chosen ? (
            <RunCard run={chosen} agentName={agents.find((item) => item.id === chosen.agent)?.name || chosen.agent} nowMs={nowMs} onOpenNote={onOpenNote} onClose={() => setSelected(null)} />
          ) : (
            <Legend />
          )}
        </aside>
      </div>
    </div>
  );
}

function RunCard({ run, agentName, nowMs, onOpenNote, onClose }: {
  run: AgentRun; agentName: string; nowMs: number; onOpenNote?: (path: string) => void; onClose: () => void;
}) {
  const running = RUNNING.has(run.status);
  const seconds = running && run.startedAt ? (nowMs - serverTime(run.startedAt)) / 1_000 : (run.durationMs ?? 0) / 1_000;
  return (
    <div className="bb-subcard space-y-3 p-4 text-sm" style={{ "--agent": colorOf(run.agent) } as React.CSSProperties}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="bb-lanes__tag mb-1.5 inline-flex">{agentName}</p>
          <h3 className="font-semibold">{jobLabel(run.type)}</h3>
          <p className="text-muted">{noteName(run)}</p>
        </div>
        <button type="button" className="bb-action bb-action--quiet px-2 text-xs" onClick={onClose}>Clear</button>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
        <dt className="text-muted">State</dt>
        <dd className={FAILED.has(run.status) ? "text-danger" : ""}>{running ? stageText(run) : FAILED.has(run.status) ? "Failed" : "Done"}</dd>
        <dt className="text-muted">Started</dt>
        <dd className="tabular-nums">{clockTime(run.startedAt, true) || "—"}</dd>
        <dt className="text-muted">Time</dt>
        <dd className="tabular-nums"><Clock3 className="mr-1 inline size-3 align-[-1px]" aria-hidden="true" />{formatSeconds(seconds)}</dd>
        {run.model && <><dt className="text-muted">Model</dt><dd className="break-all">{run.model}{run.provider ? ` · ${run.provider}` : ""}</dd></>}
      </dl>
      {run.error && <p className="rounded-[var(--radius-control)] bg-accent-soft p-2.5 text-xs leading-5 text-accent-ink">{run.error}</p>}
      <div className="flex flex-wrap gap-2">
        {run.notePath && onOpenNote && (
          <button type="button" className="bb-action px-3 text-xs" onClick={() => onOpenNote(run.notePath!)}>Open note <ArrowUpRight className="size-3.5" aria-hidden="true" /></button>
        )}
        <button type="button" className="bb-action px-3 text-xs" onClick={() => openAgent(run.agent)}>{agentName}</button>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <div className="bb-subcard space-y-3 p-4 text-xs leading-5 text-muted">
      <h3 className="text-sm font-semibold text-foreground">How to read it</h3>
      <ul className="space-y-2">
        <li className="flex items-center gap-2.5"><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="#4F7CCB" /></svg>A job that ended well</li>
        <li className="flex items-center gap-2.5"><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="var(--color-panel)" stroke="#4F7CCB" strokeWidth="3" /><circle cx="8" cy="8" r="2.5" fill="#4F7CCB" /></svg>A job running now</li>
        <li className="flex items-center gap-2.5"><svg width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="var(--color-panel)" stroke="var(--color-danger)" strokeWidth="2.5" /><path d="M5.5 5.5 10.5 10.5 M10.5 5.5 5.5 10.5" stroke="var(--color-danger)" strokeWidth="2" /></svg>A job that failed</li>
        <li className="flex items-center gap-2.5"><svg width="16" height="16" aria-hidden="true"><path d="M3 14 C3 8, 13 8, 13 2" fill="none" stroke="#2E9C83" strokeWidth="2" /></svg>The same note, passed to the next agent</li>
      </ul>
      <p>Each column is one agent. Point at a job to follow its note; select it to see the details.</p>
    </div>
  );
}
