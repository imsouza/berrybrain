"use client";

import { useEffect, useSyncExternalStore } from "react";
import { readResource } from "@/lib/read-resource";
import { serverTime } from "@/lib/dates";
import { lightModeActive } from "@/lib/performance-mode";
import type { AgentState } from "./agent-sprite";

/*
 * One reader of the live agents for the whole interface. The home page, the sidebar,
 * the editor and Monitor all show the same agents: they must not ask the server
 * once each, and they must never disagree.
 */

export type AgentJob = {
  id: number;
  type: string;
  noteTitle: string;
  notePath: string;
  stage: string;
  provider: string;
  model: string;
  elapsedSeconds: number;
};

export type LiveAgent = {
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

export type AgentsSnapshot = {
  agents: LiveAgent[];
  worker: { online: boolean; lastHeartbeatAt: string | null };
  working: number;
  queued: number;
};

type Store = {
  snapshot: AgentsSnapshot | null;
  /** When the snapshot arrived, to let the time of a job run between two answers. */
  readAt: number;
  failed: boolean;
  /** Agents that finished a job since the last answer: they celebrate for a moment. */
  finished: Record<string, number>;
};

const BUSY_MS = 3_000;
const QUIET_MS = 10_000;
const FINISHED_MS = 2_400;

let store: Store = { snapshot: null, readAt: 0, failed: false, finished: {} };
let api = "";
let users = 0;
let timer = 0;
let clearFinished = 0;
let generation = 0;
const listeners = new Set<() => void>();
const completedAt: Record<string, number> = {};

function publish(next: Partial<Store>) {
  store = { ...store, ...next };
  for (const listener of listeners) listener();
}

async function poll() {
  window.clearTimeout(timer);
  const mine = generation;
  let wait = QUIET_MS;
  if (!document.hidden && api !== "__demo__") {
    try {
      const value = await readResource<AgentsSnapshot>(`${api}/api/v1/agents/live`, 10_000);
      if (!Array.isArray(value.agents)) throw new Error("Unexpected answer");
      if (mine !== generation) return;
      const done: Record<string, number> = {};
      for (const agent of value.agents) {
        const last = serverTime(agent.lastCompletedAt) || 0;
        if (completedAt[agent.id] !== undefined && last > completedAt[agent.id]) done[agent.id] = last;
        completedAt[agent.id] = last;
      }
      if (Object.keys(done).length) {
        window.clearTimeout(clearFinished);
        clearFinished = window.setTimeout(() => publish({ finished: {} }), FINISHED_MS);
      }
      publish({ snapshot: value, readAt: Date.now(), failed: false, ...(Object.keys(done).length ? { finished: done } : {}) });
      if (value.working || (value.worker.online && value.queued)) wait = BUSY_MS;
    } catch {
      if (mine !== generation) return;
      publish({ failed: true });
    }
  }
  // A slow computer reads less often: drawing the answer also costs it time.
  if (lightModeActive()) wait *= 3;
  if (users > 0 && mine === generation) timer = window.setTimeout(poll, wait);
}

function visible() {
  if (!document.hidden && users > 0) void poll();
}

function start(apiUrl: string) {
  users += 1;
  if (users === 1 || apiUrl !== api) {
    api = apiUrl;
    generation += 1;
    document.addEventListener("visibilitychange", visible);
    void poll();
  }
}

function stop() {
  users = Math.max(0, users - 1);
  if (users) return;
  generation += 1;
  window.clearTimeout(timer);
  document.removeEventListener("visibilitychange", visible);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The live agents, read every few seconds while anything on the page shows them. */
export function useAgents(apiUrl: string): Store {
  useEffect(() => {
    start(apiUrl);
    return stop;
  }, [apiUrl]);
  return useSyncExternalStore(subscribe, () => store, () => store);
}

/** Read again now: after a change that surely gives the agents work. */
// ---------- The agent that the person opened ----------

let openedAgent: string | null = null;
const openListeners = new Set<() => void>();

export function openAgent(id: string | null) {
  openedAgent = id;
  for (const listener of openListeners) listener();
}

export function useOpenedAgent() {
  return useSyncExternalStore(
    (listener) => { openListeners.add(listener); return () => { openListeners.delete(listener); }; },
    () => openedAgent,
    () => null,
  );
}

// ---------- Words shared by every view of the agents ----------

export const STATE_LABELS: Record<AgentState, string> = {
  working: "Working", waiting: "Next up", paused: "Paused", idle: "Resting", offline: "Offline",
};

export const STATE_TONES: Record<AgentState, string> = {
  working: "var(--color-success)",
  waiting: "var(--color-warning)",
  paused: "var(--color-warning)",
  idle: "var(--color-muted-faint)",
  offline: "var(--color-danger)",
};

/** The steps of one job, in order. The Worker reports the step it is in. */
export const STEPS = [
  { id: "start", label: "Starting", stages: ["claimed", "payload_validating", "dependencies_checking"] },
  { id: "context", label: "Reading the context", stages: ["context_loading"] },
  { id: "model", label: "Choosing the model", stages: ["provider_resolving"] },
  { id: "ask", label: "Asking the model", stages: ["model_calling"] },
  { id: "check", label: "Checking the answer", stages: ["response_validating", "judge_evaluating"] },
  { id: "save", label: "Saving", stages: ["artifact_persisting"] },
] as const;

export function stepIndex(stage: string): number {
  return STEPS.findIndex((step) => (step.stages as readonly string[]).includes(stage));
}

export function stageText(job: Pick<AgentJob, "stage" | "model">) {
  if (job.stage === "model_calling") return job.model ? `asking ${job.model.split("/").pop()}` : "asking the model";
  const step = STEPS[stepIndex(job.stage)];
  return step ? step.label.toLowerCase() : "working";
}

export function quietText(agent: Pick<LiveAgent, "state" | "role">) {
  if (agent.state === "waiting") return "Waits for its turn in the queue.";
  if (agent.state === "paused") return "Waits until the AI is available.";
  if (agent.state === "offline") return "The Worker is offline.";
  return agent.role;
}

export function summaryText(online: boolean, working: number, queued: number) {
  if (!online) return queued
    ? `The Worker is offline. ${queued.toLocaleString()} ${queued === 1 ? "job waits" : "jobs wait"} for it.`
    : "The Worker is offline, so no agent can work.";
  const queue = queued ? ` · ${queued.toLocaleString()} in queue` : "";
  if (!working) return queued ? `No job is running right now${queue}` : "All done. The agents wait for your next change.";
  return `${working.toLocaleString()} ${working === 1 ? "job" : "jobs"} running now${queue}`;
}

export function formatSeconds(seconds: number) {
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  return minutes < 60 ? `${minutes}m ${String(whole % 60).padStart(2, "0")}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The time of a job runs on the screen between two answers of the server. */
export function useNow(active: boolean) {
  return useSyncExternalStore(
    (listener) => {
      if (!active) return () => {};
      const id = window.setInterval(listener, 1_000);
      return () => window.clearInterval(id);
    },
    () => (active ? Math.floor(Date.now() / 1_000) * 1_000 : 0),
    () => 0,
  );
}
