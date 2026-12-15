"use client";

import { SplitBar, UsageColumns } from "@/components/ai-usage";
import { compactNumber, formatCost, tokensOf, useAIUsage } from "@/lib/ai-usage";

type Snapshot = {
  notes: { total: number; unassimilated: number };
  jobs: { total: number; pending: number; active: number; failed: number; byStatus?: Record<string, number> };
};

/** States that mean the same thing for a person are one line of the chart. */
const OUTCOMES = [
  { label: "Completed", color: "#96B55C", states: ["completed"] },
  { label: "Replaced by a newer job", color: "#8B6F9F", states: ["superseded"] },
  { label: "Failed", color: "#CC4168", states: ["failed", "dead_letter"] },
  { label: "Waiting", color: "#D4A843", states: ["pending"] },
  { label: "Running", color: "#4F7CCB", states: ["running", "cancel_requested"] },
  { label: "Cancelled", color: "#6B8FAF", states: ["cancelled"] },
] as const;

const number = (value: number) => value.toLocaleString();

export function WorkspaceCharts({ stats, apiUrl, onOpenUsage }: { stats: Snapshot; apiUrl: string; onOpenUsage: () => void }) {
  const assimilated = Math.max(0, stats.notes.total - stats.notes.unassimilated);
  const ratio = stats.notes.total ? Math.min(1, assimilated / stats.notes.total) : 0;
  const statuses: Record<string, number> = stats.jobs.byStatus || {
    pending: stats.jobs.pending, running: stats.jobs.active, failed: stats.jobs.failed,
  };
  const known = new Set<string>(OUTCOMES.flatMap((outcome) => [...outcome.states]));
  const outcomes = [
    ...OUTCOMES.map(({ label, color, states }) => ({
      label, color, count: states.reduce((sum, state) => sum + (statuses[state] || 0), 0),
    })),
    {
      label: "Other",
      color: "var(--color-muted)",
      count: Object.entries(statuses).reduce((sum, [state, count]) => sum + (known.has(state) ? 0 : count), 0),
    },
  ].filter((outcome) => outcome.count > 0);
  const total = outcomes.reduce((sum, outcome) => sum + outcome.count, 0);
  return <div className="mt-4 grid gap-4 lg:grid-cols-3" data-testid="workspace-charts">
    <figure className="bb-subcard p-4">
      <figcaption className="text-xs font-semibold">Note assimilation</figcaption>
      <div className="mt-3 flex items-center gap-5">
        <svg className="size-28 shrink-0" viewBox="0 0 120 120" role="img" aria-label={`${assimilated} of ${stats.notes.total} notes assimilated`}>
          <circle cx="60" cy="60" r="44" fill="none" stroke="var(--color-border)" strokeWidth="10" />
          <circle cx="60" cy="60" r="44" fill="none" stroke="var(--color-accent)" strokeWidth="10" pathLength="100" strokeDasharray={`${ratio * 100} 100`} strokeLinecap={ratio ? "round" : "butt"} transform="rotate(-90 60 60)" />
          <text x="60" y="64" textAnchor="middle" fill="currentColor" fontSize="22" fontWeight="600">{stats.notes.total ? `${Math.floor(ratio * 100)}%` : "—"}</text>
        </svg>
        <div className="space-y-2 text-xs text-muted">
          <p><strong className="text-foreground tabular-nums">{number(assimilated)}</strong> in the graph</p>
          <p><strong className="text-foreground tabular-nums">{number(stats.notes.unassimilated)}</strong> still to process</p>
        </div>
      </div>
    </figure>
    <UsageFigure apiUrl={apiUrl} onOpenUsage={onOpenUsage} />
    <figure className="bb-subcard p-4">
      <figcaption className="flex justify-between gap-2 text-xs font-semibold"><span>Automatic jobs</span><span className="font-medium tabular-nums text-muted">{number(total)} since the start</span></figcaption>
      <div className="mt-4 flex h-3 gap-[2px] overflow-hidden rounded-full" role="img" aria-label={outcomes.map(({ label, count }) => `${label}: ${count}`).join(", ") || "No jobs"}>
        {outcomes.length
          ? outcomes.map(({ label, count, color }) => <div key={label} style={{ flexGrow: count, flexBasis: 3, backgroundColor: color }} title={`${label}: ${number(count)}`} />)
          : <div className="flex-1 bg-border" />}
      </div>
      <dl className="mt-3 space-y-1.5 text-2xs">
        {outcomes.map(({ label, count, color }) => <div key={label} className="flex min-w-0 items-center justify-between gap-2">
          <dt className="flex min-w-0 items-center gap-1.5 text-muted"><span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} /><span className="truncate">{label}</span></dt><dd className="tabular-nums">{number(count)}</dd>
        </div>)}
      </dl>
    </figure>
  </div>;
}

function UsageFigure({ apiUrl, onOpenUsage }: { apiUrl: string; onOpenUsage: () => void }) {
  const { usage, failed } = useAIUsage(apiUrl, 30);
  return (
    <figure className="bb-subcard flex flex-col p-4">
      <figcaption className="flex justify-between gap-2 text-xs font-semibold">
        <span>AI use, last 30 days</span>
        <button type="button" className="font-medium text-muted underline decoration-border underline-offset-2 hover:text-foreground" onClick={onOpenUsage}>Details</button>
      </figcaption>
      {usage && usage.total.calls > 0 ? (
        <>
          <p className="mb-3 mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted">
            {usage.total.measuredCalls > 0 && <span><strong className="text-xl font-semibold tabular-nums text-foreground">{compactNumber(tokensOf(usage.total))}</strong> tokens</span>}
            <span><strong className={`font-semibold tabular-nums text-foreground ${usage.total.measuredCalls ? "" : "text-xl"}`}>{number(usage.total.calls)}</strong> calls</span>
            {usage.total.measuredCalls > 0 && <span className="tabular-nums">Cost: {formatCost(usage.total)}</span>}
          </p>
          {usage.total.measuredCalls > 0 && <div className="mb-3"><SplitBar bucket={usage.total} /></div>}
          {usage.total.measuredCalls > 0
            ? <div className="mt-auto"><UsageColumns usage={usage} className="h-16" compact /></div>
            : <p className="my-auto text-xs leading-5 text-muted">These calls ran before BerryBrain counted tokens. New calls show tokens and cost here.</p>}
        </>
      ) : (
        <p className="my-auto py-6 text-center text-xs text-muted">
          {usage ? "No AI calls yet." : failed ? "AI use is not available right now." : "Loading…"}
        </p>
      )}
    </figure>
  );
}
