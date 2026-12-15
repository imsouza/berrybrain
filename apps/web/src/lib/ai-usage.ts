"use client";

import { useCallback, useEffect, useState } from "react";
import { readResource } from "@/lib/read-resource";

export type UsageBucket = {
  name: string;
  calls: number;
  failed: number;
  measuredCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  costComplete: boolean;
  remote?: boolean;
  /** Where the calls ran: this computer (Ollama) or a provider in the cloud. */
  localCalls?: number;
  localTokens?: number;
  cloudCalls?: number;
  cloudTokens?: number;
};

export type ModelPrice = { input: number; output: number };

export type AIUsage = {
  days: number;
  total: UsageBucket;
  models: UsageBucket[];
  tasks: UsageBucket[];
  daily: UsageBucket[];
  prices: Record<string, ModelPrice>;
  unpricedModels: string[];
};

export function useAIUsage(apiUrl: string, days: number) {
  const [usage, setUsage] = useState<AIUsage | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let stopped = false;
    setFailed(false);
    readResource<AIUsage>(`${apiUrl}/api/v1/ai/usage?days=${days}`)
      .then((value) => {
        if (stopped) return;
        if (value.total && Array.isArray(value.daily)) setUsage(value);
        else setFailed(true);
      })
      .catch(() => { if (!stopped) setFailed(true); });
    return () => { stopped = true; };
  }, [apiUrl, days, revision]);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  return { usage, failed, reload };
}

export const tokensOf = (bucket: UsageBucket) => bucket.inputTokens + bucket.outputTokens;

export type Metric = "tokens" | "calls";

/** The local and the cloud part of a bucket, in tokens or in calls. */
export function sides(bucket: UsageBucket, metric: Metric = "tokens") {
  return metric === "tokens"
    ? { local: bucket.localTokens || 0, cloud: bucket.cloudTokens || 0 }
    : { local: bucket.localCalls || 0, cloud: bucket.cloudCalls || 0 };
}

export function compactNumber(value: number): string {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function formatCost(bucket: Pick<UsageBucket, "costUsd" | "costComplete">): string {
  const digits = bucket.costUsd > 0 && bucket.costUsd < 1 ? 4 : 2;
  const value = `$${bucket.costUsd.toFixed(digits)}`;
  if (bucket.costComplete) return value;
  return bucket.costUsd > 0 ? `≥ ${value}` : "Unknown";
}

/** Every day of the period, also the days without calls: the gaps are data too. */
export function everyDay(usage: AIUsage, now = new Date()): UsageBucket[] {
  const known = new Map(usage.daily.map((day) => [day.name, day]));
  return Array.from({ length: usage.days }, (_, index) => {
    const date = new Date(now.getTime() - (usage.days - 1 - index) * 86_400_000);
    const name = date.toISOString().slice(0, 10);
    return known.get(name) || {
      name, calls: 0, failed: 0, measuredCalls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, costComplete: true,
      localCalls: 0, localTokens: 0, cloudCalls: 0, cloudTokens: 0,
    };
  });
}

const TASKS: Record<string, string> = {
  "ask-answer": "Ask",
  "ask-suggestions": "Question suggestions",
  "artifact-judge": "Judge",
  "template-only": "Judge",
  assimilation: "Concepts of notes",
  "concept-extract": "Concepts of notes",
  "classify-note": "Note classification",
  connections: "Connections",
  "infer-connections": "Inferred connections",
  "graph-infer": "Inferred connections",
  "graph-inference": "Inferred connections",
  "connection-insight": "Connection explanation",
  "connection-reason": "Connection explanation",
  "enrich-node": "Graph node descriptions",
  "node-enrich": "Graph node descriptions",
  "enrich-node-now": "Graph node descriptions (asked by you)",
  "insight-generate": "Insights",
  "content-insight": "Insights",
  "daily-insights": "Insights",
  "graph-insight": "Graph insights",
  "expand-concept": "Notes from concepts",
  "embedding-query": "Search",
  "web-validation": "Web comparison",
  embedding: "Search index",
  graph_inference: "Graph inference",
};

export function taskLabel(name: string): string {
  if (TASKS[name]) return TASKS[name];
  const words = name.replaceAll(/[-_]/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
