"use client";

import { useState } from "react";
import { apiFetch } from "@/contexts/workspace-context";
import {
  compactNumber, everyDay, formatCost, taskLabel, tokensOf, useAIUsage, type AIUsage, type ModelPrice,
} from "@/lib/ai-usage";

const PERIODS = [7, 30, 90] as const;

/** Tokens of each day, as columns. The same numbers are in the table below it. */
export function UsageColumns({ usage, className = "h-24" }: { usage: AIUsage; className?: string }) {
  const [active, setActive] = useState<number | null>(null);
  const days = everyDay(usage);
  const max = Math.max(1, ...days.map(tokensOf));
  const shown = active === null ? null : days[active];
  const total = days.reduce((sum, day) => sum + tokensOf(day), 0);
  return (
    <div>
      <div
        className={`flex items-end gap-[2px] border-b border-border ${className}`}
        role="img"
        aria-label={`Tokens of each day, last ${usage.days} days: ${total.toLocaleString()} in total`}
        onPointerLeave={() => setActive(null)}
      >
        {days.map((day, index) => {
          const tokens = tokensOf(day);
          return (
            <div key={day.name} className="flex h-full min-w-0 flex-1 items-end justify-center" onPointerEnter={() => setActive(index)}>
              <div
                className="w-full max-w-6 rounded-t-[4px]"
                style={{
                  height: tokens ? `max(2px, ${(tokens / max) * 100}%)` : 0,
                  background: "#4F7CCB",
                  opacity: active === null || active === index ? 1 : 0.45,
                }}
              />
            </div>
          );
        })}
      </div>
      <p className="mt-1.5 flex justify-between gap-2 text-[11px] tabular-nums text-muted">
        {shown ? (
          <span className="truncate text-foreground">
            {formatDay(shown.name)}: {tokensOf(shown).toLocaleString()} tokens · {shown.calls.toLocaleString()} calls
          </span>
        ) : (
          <><span>{formatDay(days[0].name)}</span><span>{formatDay(days[days.length - 1].name)}</span></>
        )}
      </p>
    </div>
  );
}

export function AIUsagePanel({ apiUrl }: { apiUrl: string }) {
  const [days, setDays] = useState<number>(30);
  const { usage, failed, reload } = useAIUsage(apiUrl, days);

  if (!usage) {
    return (
      <div className="py-12 text-center text-xs text-muted" role={failed ? "alert" : "status"}>
        {failed ? "AI usage could not be loaded." : "Loading AI usage…"}
        {failed && <button type="button" className="ml-2 underline" onClick={reload}>Retry</button>}
      </div>
    );
  }
  const { total } = usage;
  const silent = total.calls - total.measuredCalls;
  return (
    <div className="space-y-4 pt-2" data-testid="ai-usage">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">Tokens that the provider or Ollama counted for each call.</p>
        <div className="bb-segmented" role="group" aria-label="Period">
          {PERIODS.map((period) => (
            <button key={period} type="button" aria-pressed={days === period} onClick={() => setDays(period)}>{period} days</button>
          ))}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Figure label="Read by the AI" value={compactNumber(total.inputTokens)} unit="tokens" />
        <Figure label="Written by the AI" value={compactNumber(total.outputTokens)} unit="tokens" />
        <Figure label="Calls" value={compactNumber(total.calls)} unit={total.failed ? `${total.failed.toLocaleString()} failed` : "no failures"} />
        <Figure label="Cost" value={formatCost(total)} unit={total.costComplete ? "for every call" : usage.unpricedModels.length ? "some models have no price" : "some calls were not counted"} />
      </dl>

      {total.calls === 0 ? (
        <p className="bb-subcard p-5 text-center text-xs text-muted">No AI calls in this period.</p>
      ) : (
        <>
          <figure className="bb-subcard p-4">
            <figcaption className="mb-3 text-xs font-semibold">Tokens per day</figcaption>
            <UsageColumns usage={usage} />
            <details className="mt-2 text-[11px] text-muted">
              <summary className="cursor-pointer">Show as a table</summary>
              <table className="mt-2 w-full tabular-nums">
                <thead><tr className="text-left"><th className="font-medium">Day</th><th className="text-right font-medium">Tokens</th><th className="text-right font-medium">Calls</th><th className="text-right font-medium">Cost</th></tr></thead>
                <tbody>{usage.daily.map((day) => (
                  <tr key={day.name} className="border-t border-border"><td className="py-1">{day.name}</td><td className="text-right">{tokensOf(day).toLocaleString()}</td><td className="text-right">{day.calls.toLocaleString()}</td><td className="text-right">{formatCost(day)}</td></tr>
                ))}</tbody>
              </table>
            </details>
          </figure>
          {silent > 0 && (
            <p className="text-[11px] text-muted">
              {silent.toLocaleString()} of {total.calls.toLocaleString()} calls have no token count: they failed, ran before version 1.5.3, or the provider does not report it.
            </p>
          )}

          <section className="bb-subcard p-4" aria-label="Use by task">
            <h3 className="mb-3 text-xs font-semibold">What used the AI</h3>
            <ul className="space-y-2.5">
              {groupTasks(usage).slice(0, 10).map((task) => (
                <li key={task.name}>
                  <div className="flex justify-between gap-3 text-xs">
                    <span className="truncate text-foreground">{task.name}</span>
                    <span className="shrink-0 tabular-nums text-muted">{compactNumber(task.tokens)} tokens · {task.calls.toLocaleString()} calls</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-border" aria-hidden="true">
                    <div className="h-full rounded-full" style={{ background: "#4F7CCB", width: `${task.share * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <ModelTable usage={usage} apiUrl={apiUrl} onSaved={reload} />
        </>
      )}
    </div>
  );
}

function groupTasks(usage: AIUsage) {
  const tasks = new Map<string, { name: string; tokens: number; calls: number }>();
  for (const task of usage.tasks) {
    const name = taskLabel(task.name);
    const entry = tasks.get(name) || { name, tokens: 0, calls: 0 };
    entry.tokens += tokensOf(task);
    entry.calls += task.calls;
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
    <section className="bb-subcard p-4" aria-label="Use by model">
      <h3 className="text-xs font-semibold">Models and prices</h3>
      <p className="mt-1 text-[11px] leading-4 text-muted">
        Write the price of your provider, in US dollars per 1 million tokens, to see the cost. Local models have no cost per call.
      </p>
      <ul className="mt-3 divide-y divide-border">
        {usage.models.map((model) => {
          const price = priceOf(model.name);
          return (
            <li key={model.name} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-1 last:pb-0">
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-xs font-medium text-foreground" title={model.name}>{model.name}</p>
                <p className="mt-0.5 text-[11px] tabular-nums text-muted">
                  {compactNumber(tokensOf(model))} tokens · {model.calls.toLocaleString()} calls · {model.remote ? formatCost(model) : "local"}
                </p>
              </div>
              {model.remote && (
                <div className="flex gap-2">
                  {(["input", "output"] as const).map((field) => (
                    <label key={field} className="text-[11px] text-muted">
                      <span className="mb-1 block">{field === "input" ? "Read" : "Written"}</span>
                      <input
                        className="bb-field h-8 !w-20 px-2 text-xs tabular-nums"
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
        <p className="text-[11px] text-muted" role="status">{status}</p>
        <button type="button" className="bb-action bb-action--primary h-8 px-3 text-xs font-medium" disabled={saving || !Object.keys(draft).length} onClick={() => void save()}>
          {saving ? "Saving…" : "Save prices"}
        </button>
      </div>
    </section>
  );
}

function Figure({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="bb-subcard min-w-0 p-3">
      <dt className="text-[11px] text-muted">{label}</dt>
      <dd className="mt-1 truncate text-xl font-semibold tabular-nums text-foreground">{value}</dd>
      <dd className="mt-0.5 text-[11px] text-muted">{unit}</dd>
    </div>
  );
}

function formatDay(name: string) {
  return new Date(`${name}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
