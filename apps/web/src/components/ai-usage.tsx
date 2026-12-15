"use client";

import { useState } from "react";
import { apiFetch } from "@/contexts/workspace-context";
import {
  compactNumber, everyDay, formatCost, sides, taskLabel, tokensOf, useAIUsage,
  type AIUsage, type Metric, type ModelPrice, type UsageBucket,
} from "@/lib/ai-usage";

const PERIODS = [7, 30, 90] as const;

export const SIDES = [
  { key: "local", label: "On this computer", short: "Local", color: "var(--chart-local)" },
  { key: "cloud", label: "In the cloud", short: "Cloud", color: "var(--chart-cloud)" },
] as const;

function Legend({ className = "" }: { className?: string }) {
  return (
    <span className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted ${className}`}>
      {SIDES.map((side) => (
        <span key={side.key} className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-[3px]" style={{ background: side.color }} aria-hidden="true" />{side.label}
        </span>
      ))}
    </span>
  );
}

/**
 * Each day as one column: the part that ran on this computer below, the part that
 * went to the cloud above. The same numbers are in the table under the chart.
 */
export function UsageColumns({ usage, className = "h-24", metric = "tokens", compact = false }: {
  usage: AIUsage; className?: string; metric?: Metric; compact?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  const days = everyDay(usage);
  const values = days.map((day) => sides(day, metric));
  const max = Math.max(1, ...values.map((value) => value.local + value.cloud));
  const total = values.reduce((sum, value) => sum + value.local + value.cloud, 0);
  const unit = metric === "tokens" ? "tokens" : "calls";
  const shown = active === null ? null : { day: days[active], ...values[active] };
  return (
    <div>
      <div className="relative">
        {!compact && (
          <span className="pointer-events-none absolute inset-x-0 top-0 flex items-start border-t border-dashed border-border" aria-hidden="true">
            <span className="-mt-2.5 bg-surface pr-1.5 text-2xs tabular-nums text-muted-soft">{compactNumber(max)}</span>
          </span>
        )}
        <div
          className={`flex items-end gap-[3px] border-b border-border ${compact ? "" : "pt-3"} ${className}`}
          role="img"
          aria-label={`${unit} of each day, last ${usage.days} days: ${total.toLocaleString()} in total, ${values.reduce((sum, value) => sum + value.local, 0).toLocaleString()} on this computer and ${values.reduce((sum, value) => sum + value.cloud, 0).toLocaleString()} in the cloud`}
          onPointerLeave={() => setActive(null)}
        >
          {days.map((day, index) => {
            const { local, cloud } = values[index];
            const sum = local + cloud;
            return (
              <div key={day.name} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end" onPointerEnter={() => setActive(index)}>
                <div
                  className="bb-column flex w-full max-w-7 flex-col-reverse gap-[2px]"
                  style={{ height: sum ? `max(3px, ${(sum / max) * 100}%)` : 0, opacity: active === null || active === index ? 1 : 0.4, "--i": index } as React.CSSProperties}
                >
                  {local > 0 && <div className={`min-h-px w-full ${cloud ? "" : "rounded-t-[4px]"}`} style={{ flexGrow: local, flexBasis: 0, background: "var(--chart-local)" }} />}
                  {cloud > 0 && <div className="min-h-px w-full rounded-t-[4px]" style={{ flexGrow: cloud, flexBasis: 0, background: "var(--chart-cloud)" }} />}
                </div>
              </div>
            );
          })}
        </div>
        {shown && !compact && (
          <div
            className="bb-popover pointer-events-none absolute bottom-full z-10 mb-2 w-48 -translate-x-1/2 p-3 text-xs"
            style={{ left: `clamp(6rem, ${((active! + 0.5) / days.length) * 100}%, calc(100% - 6rem))` }}
            role="status"
          >
            <p className="mb-1.5 font-semibold">{formatDay(shown.day.name)}</p>
            {SIDES.map((side) => (
              <p key={side.key} className="flex items-center justify-between gap-3 tabular-nums">
                <span className="flex items-center gap-1.5 text-muted"><span className="size-2 rounded-[2px]" style={{ background: side.color }} />{side.short}</span>
                <span>{shown[side.key].toLocaleString()}</span>
              </p>
            ))}
            <p className="mt-1.5 border-t border-border pt-1.5 text-muted tabular-nums">{shown.day.calls.toLocaleString()} calls{shown.day.failed ? ` · ${shown.day.failed} failed` : ""}</p>
          </div>
        )}
      </div>
      <p className="mt-1.5 flex justify-between gap-2 text-2xs tabular-nums text-muted">
        {compact && shown ? (
          <span className="truncate text-foreground">
            {formatDay(shown.day.name)}: {compactNumber(shown.local)} local · {compactNumber(shown.cloud)} cloud
          </span>
        ) : (
          <><span>{formatDay(days[0].name)}</span><span>{formatDay(days[days.length - 1].name)}</span></>
        )}
      </p>
    </div>
  );
}

/** How the whole period divides between this computer and the cloud. */
export function SplitBar({ bucket, metric = "tokens" }: { bucket: UsageBucket; metric?: Metric }) {
  const { local, cloud } = sides(bucket, metric);
  const sum = local + cloud;
  if (!sum) return null;
  return (
    <div>
      <div className="flex h-2.5 gap-[2px] overflow-hidden rounded-full" role="img" aria-label={`${Math.round((local / sum) * 100)}% on this computer, ${Math.round((cloud / sum) * 100)}% in the cloud`}>
        {local > 0 && <div className="bb-bar" style={{ flexGrow: local, flexBasis: 0, background: "var(--chart-local)" }} />}
        {cloud > 0 && <div className="bb-bar" style={{ flexGrow: cloud, flexBasis: 0, background: "var(--chart-cloud)", "--i": 3 } as React.CSSProperties} />}
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs">
        {SIDES.map((side) => {
          const value = side.key === "local" ? local : cloud;
          return (
            <span key={side.key} className="flex items-center gap-1.5 text-muted">
              <span className="size-2.5 rounded-[3px]" style={{ background: side.color }} aria-hidden="true" />
              {side.label} <strong className="font-semibold tabular-nums text-foreground">{compactNumber(value)}</strong>
              <span className="tabular-nums">{Math.round((value / sum) * 100)}%</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function AIUsagePanel({ apiUrl }: { apiUrl: string }) {
  const [days, setDays] = useState<number>(30);
  const [metric, setMetric] = useState<Metric>("tokens");
  const { usage, failed, reload } = useAIUsage(apiUrl, days);

  if (!usage) {
    return failed ? (
      <div className="py-16 text-center text-sm text-muted" role="alert">
        AI usage could not be loaded.
        <button type="button" className="bb-action ml-3 px-3 text-xs" onClick={reload}>Try again</button>
      </div>
    ) : (
      <div className="space-y-4" role="status" aria-label="Loading AI usage">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((index) => <div key={index} className="bb-skeleton h-24" />)}</div>
        <div className="bb-skeleton h-64" />
      </div>
    );
  }
  const { total } = usage;
  const silent = total.calls - total.measuredCalls;
  const local = sides(total, "tokens").local;
  const cloud = sides(total, "tokens").cloud;
  return (
    <div className="space-y-5" data-testid="ai-usage">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-muted">Tokens that Ollama or the cloud provider counted for each call, split by where the call ran.</p>
        <div className="bb-segmented" role="group" aria-label="Period">
          {PERIODS.map((period) => (
            <button key={period} type="button" aria-pressed={days === period} onClick={() => setDays(period)}>{period} days</button>
          ))}
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="bb-subcard flex flex-col gap-4 p-4">
          <div>
            <p className="text-xs text-muted">Tokens in {usage.days} days</p>
            <p className="mb-3 mt-0.5 text-3xl font-semibold tabular-nums tracking-tight">{compactNumber(local + cloud)}</p>
            {local + cloud > 0 ? <SplitBar bucket={total} /> : <p className="text-xs text-muted">No call of this period reported tokens.</p>}
          </div>
          {total.calls > 0 && (
            <div className="mt-auto border-t border-border pt-3">
              <p className="mb-2 text-xs text-muted">Calls</p>
              <SplitBar bucket={total} metric="calls" />
            </div>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-3">
          <Figure label="Calls" value={compactNumber(total.calls)} unit={`${compactNumber(total.localCalls || 0)} local · ${compactNumber(total.cloudCalls || 0)} cloud`} />
          <Figure label="Failed calls" value={total.failed.toLocaleString()} unit={total.calls ? `${((total.failed / total.calls) * 100).toFixed(1)}% of the calls` : "no calls"} tone={total.failed ? "danger" : undefined} />
          <Figure label="Read · written" value={`${compactNumber(total.inputTokens)} · ${compactNumber(total.outputTokens)}`} unit="tokens in · tokens out" />
          <Figure label="Cost" value={formatCost(total)} unit={total.costComplete ? "local calls cost nothing" : usage.unpricedModels.length ? "some models have no price" : "some calls were not counted"} />
        </dl>
      </div>

      {total.calls === 0 ? (
        <p className="bb-subcard p-8 text-center text-sm text-muted">No AI calls in this period.</p>
      ) : (
        <>
          <figure className="bb-subcard p-4 sm:p-5">
            <figcaption className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm font-semibold">{metric === "tokens" ? "Tokens" : "Calls"} per day</span>
              <Legend className="order-3 w-full sm:order-none sm:w-auto" />
              <span className="bb-segmented" role="group" aria-label="Measure">
                <button type="button" aria-pressed={metric === "tokens"} onClick={() => setMetric("tokens")}>Tokens</button>
                <button type="button" aria-pressed={metric === "calls"} onClick={() => setMetric("calls")}>Calls</button>
              </span>
            </figcaption>
            <UsageColumns usage={usage} metric={metric} className="h-48" />
            <details className="mt-3 text-xs text-muted">
              <summary className="cursor-pointer select-none hover:text-foreground">Show as a table</summary>
              <div className="mt-2 max-h-72 overflow-auto">
                <table className="w-full tabular-nums">
                  <thead className="sticky top-0 bg-surface"><tr className="text-left">
                    <th className="py-1.5 font-medium">Day</th><th className="text-right font-medium">Local tokens</th><th className="text-right font-medium">Cloud tokens</th>
                    <th className="text-right font-medium">Calls</th><th className="text-right font-medium">Cost</th>
                  </tr></thead>
                  <tbody>{[...usage.daily].reverse().map((day) => (
                    <tr key={day.name} className="border-t border-border">
                      <td className="py-1.5">{formatDay(day.name)}</td><td className="text-right">{(day.localTokens || 0).toLocaleString()}</td>
                      <td className="text-right">{(day.cloudTokens || 0).toLocaleString()}</td><td className="text-right">{day.calls.toLocaleString()}</td>
                      <td className="text-right">{formatCost(day)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </details>
          </figure>
          {silent > 0 && (
            <p className="text-xs text-muted">
              {silent.toLocaleString()} of {total.calls.toLocaleString()} calls have no token count: they failed, ran before version 1.5.3, or the provider does not report it.
            </p>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="bb-subcard p-4 sm:p-5" aria-label="Use by task">
              <h3 className="mb-1 text-sm font-semibold">What used the AI</h3>
              <Legend className="mb-4" />
              <ul className="space-y-3">
                {groupTasks(usage).slice(0, 10).map((task, index) => (
                  <li key={task.name}>
                    <div className="flex justify-between gap-3 text-sm">
                      <span className="truncate text-foreground">{task.name}</span>
                      <span className="shrink-0 text-xs tabular-nums text-muted">{compactNumber(task.tokens)} tokens · {task.calls.toLocaleString()} calls</span>
                    </div>
                    <div className="mt-1.5 flex h-2 gap-[2px]" style={{ width: `${Math.max(1, task.share * 100)}%` }} aria-hidden="true">
                      {task.local > 0 && <div className="bb-bar rounded-full" style={{ flexGrow: task.local, flexBasis: 0, background: "var(--chart-local)", "--i": index } as React.CSSProperties} />}
                      {task.cloud > 0 && <div className="bb-bar rounded-full" style={{ flexGrow: task.cloud, flexBasis: 0, background: "var(--chart-cloud)", "--i": index } as React.CSSProperties} />}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            <ModelTable usage={usage} apiUrl={apiUrl} onSaved={reload} />
          </div>
        </>
      )}
    </div>
  );
}

function groupTasks(usage: AIUsage) {
  const tasks = new Map<string, { name: string; tokens: number; calls: number; local: number; cloud: number }>();
  for (const task of usage.tasks) {
    const name = taskLabel(task.name);
    const entry = tasks.get(name) || { name, tokens: 0, calls: 0, local: 0, cloud: 0 };
    entry.tokens += tokensOf(task);
    entry.calls += task.calls;
    entry.local += task.localTokens || 0;
    entry.cloud += task.cloudTokens || 0;
    tasks.set(name, entry);
  }
  const ranked = [...tasks.values()].sort((a, b) => b.tokens - a.tokens || b.calls - a.calls);
  const max = Math.max(1, ...ranked.map((task) => task.tokens));
  return ranked.map((task) => ({ ...task, share: task.tokens / max }));
}

type PriceDraft = { input: string; output: string };

function ModelTable({ usage, apiUrl, onSaved }: { usage: AIUsage; apiUrl: string; onSaved: () => void }) {
  const [draft, setDraft] = useState<Record<string, PriceDraft>>({});
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const priceOf = (model: string): PriceDraft => draft[model] || {
    input: usage.prices[model] ? String(usage.prices[model].input) : "",
    output: usage.prices[model] ? String(usage.prices[model].output) : "",
  };
  const change = (model: string, field: keyof PriceDraft, value: string) => {
    setStatus("");
    setDraft((previous) => ({ ...previous, [model]: { ...priceOf(model), [field]: value } }));
  };

  async function save() {
    const prices: Record<string, ModelPrice> = { ...usage.prices };
    for (const [model, value] of Object.entries(draft)) {
      if (!value.input.trim() && !value.output.trim()) {
        delete prices[model];
        continue;
      }
      const input = Number(value.input.replace(",", ".") || 0);
      const output = Number(value.output.replace(",", ".") || 0);
      if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
        setStatus(`The price of ${model} is not a valid number.`);
        return;
      }
      prices[model] = { input, output };
    }
    setSaving(true);
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/ai/prices`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prices }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(typeof payload.detail === "string" ? payload.detail : "The prices could not be saved.");
      }
      setDraft({});
      setStatus("Prices saved.");
      onSaved();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The prices could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="bb-subcard p-4 sm:p-5" aria-label="Use by model">
      <h3 className="text-sm font-semibold">Models and prices</h3>
      <p className="mt-1 text-xs leading-5 text-muted">
        Write the price of your provider, in US dollars per 1 million tokens, to see the cost. Local models have no cost per call.
      </p>
      <ul className="mt-3 divide-y divide-border">
        {usage.models.map((model) => {
          const price = priceOf(model.name);
          return (
            <li key={model.name} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-0">
              <div className="min-w-0 flex-1 basis-48">
                <p className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
                  <span className="size-2.5 shrink-0 rounded-[3px]" style={{ background: model.remote ? "var(--chart-cloud)" : "var(--chart-local)" }} aria-hidden="true" />
                  <span className="truncate" title={model.name}>{model.name}</span>
                  <span className="shrink-0 text-2xs font-normal text-muted">{model.remote ? "Cloud" : "Local"}</span>
                </p>
                <p className="mt-0.5 pl-[1.125rem] text-xs tabular-nums text-muted">
                  {compactNumber(tokensOf(model))} tokens · {model.calls.toLocaleString()} calls{model.remote ? ` · ${formatCost(model)}` : " · no cost"}
                </p>
              </div>
              {model.remote && (
                <div className="flex gap-2">
                  {(["input", "output"] as const).map((field) => (
                    <label key={field} className="text-xs text-muted">
                      <span className="mb-1 block">{field === "input" ? "Read" : "Written"}</span>
                      <input
                        className="bb-field !h-9 !w-24 px-2 text-sm tabular-nums"
                        inputMode="decimal"
                        placeholder="$ / 1M"
                        aria-label={`Price of tokens ${field === "input" ? "read" : "written"} by ${model.name}, US dollars per 1 million`}
                        value={price[field]}
                        onChange={(event) => change(model.name, field, event.target.value)}
                      />
                    </label>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex items-center justify-end gap-3">
        <p className="text-xs text-muted" role="status">{status}</p>
        <button type="button" className="bb-action bb-action--primary px-4 text-sm font-medium" disabled={saving || !Object.keys(draft).length} onClick={() => void save()}>
          {saving ? "Saving…" : "Save prices"}
        </button>
      </div>
    </section>
  );
}

function Figure({ label, value, unit, tone }: { label: string; value: string; unit: string; tone?: "danger" }) {
  return (
    <div className="bb-subcard min-w-0 p-4">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-0.5 truncate text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : "text-foreground"}`}>{value}</dd>
      <dd className="mt-0.5 truncate text-xs text-muted">{unit}</dd>
    </div>
  );
}

function formatDay(name: string) {
  return new Date(`${name}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
