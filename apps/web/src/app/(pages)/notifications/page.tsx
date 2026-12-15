"use client";

import { timeAgo } from "@/lib/dates";
import { AlertCircle, CheckCheck, RotateCcw } from "lucide-react";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { jobLabel } from "@/lib/job-labels";
import { useCallback, useEffect, useState } from "react";
import { apiFetch, appPath, getApiUrl } from "@/contexts/workspace-context";
import { t } from "@/i18n";
import { noticeLook } from "@/components/notices/notice-look";

type Alert = {
  id: number;
  createdAt?: string | null;
  type: string;
  title: string;
  description: string;
  action: string;
  actionUrl?: string | null;
  read: boolean;
};

type JobBrief = {
  id: number;
  type: string;
  status: string;
  error_message?: string;
  created_at: string;
};

export default function NotificationsPage() {
  const api = getApiUrl();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [failedJobs, setFailedJobs] = useState<JobBrief[]>([]);
  const [loading, setLoading] = useState(true);
  const [retryingJobId, setRetryingJobId] = useState<number | null>(null);
  const [actionStatus, setActionStatus] = useState("");
  /** A failed action is announced at once (alert); a finished one politely (status). */
  const [actionFailed, setActionFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [notificationsRes, jobsRes] = await Promise.all([
        fetch(`${api}/api/v1/notifications?limit=100`),
        fetch(`${api}/api/v1/jobs?limit=20`),
      ]);
      if (notificationsRes.ok) {
        const d = await notificationsRes.json();
        setAlerts(d.notifications || []);
      }
      if (jobsRes.ok) {
        const d = await jobsRes.json();
        setFailedJobs((d.jobs || []).filter((j: JobBrief) => j.status === "failed" || j.status === "dead_letter"));
      }
    } catch {}
    setLoading(false);
  }, [api]);

  useEffect(() => { load(); }, [load]);

  async function retryJob(jobId: number) {
    setRetryingJobId(jobId);
    setActionStatus("");
    try {
      const response = await apiFetch(`${api}/api/v1/jobs/${jobId}/retry`, { method: "POST" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || "Retry failed.");
      await load();
      setActionFailed(false);
      setActionStatus(`Job #${jobId} queued again.`);
    } catch (error) {
      setActionFailed(true);
      setActionStatus(error instanceof Error ? error.message : "Retry failed.");
    } finally {
      setRetryingJobId(null);
    }
  }

  async function markRead(alert: Alert) {
    try {
      const response = await apiFetch(`${api}/api/v1/notifications/${alert.id}/read`, { method: "POST" });
      if (!response.ok) throw new Error("Could not mark the notification as read.");
      setAlerts((items) => items.map((item) => item.id === alert.id ? { ...item, read: true } : item));
      window.dispatchEvent(new Event("bb:notifications-changed"));
    } catch (error) {
      setActionFailed(true);
      setActionStatus(error instanceof Error ? error.message : "Could not mark the notification as read.");
    }
  }

  async function markAllRead() {
    try {
      const response = await apiFetch(`${api}/api/v1/notifications/read-all`, { method: "POST" });
      if (!response.ok) throw new Error("Could not mark notifications as read.");
      setAlerts((items) => items.map((item) => ({ ...item, read: true })));
      window.dispatchEvent(new Event("bb:notifications-changed"));
      setActionStatus("");
    } catch (error) {
      setActionFailed(true);
      setActionStatus(error instanceof Error ? error.message : "Could not mark notifications as read.");
    }
  }

  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto" aria-busy="true">
        <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:py-10">
          <span className="sr-only">{t("loadingAlerts")}</span>
          <div className="bb-skeleton h-9 w-56" />
          <div className="bb-skeleton mt-3 h-4 w-80 max-w-full" />
          <div className="mt-8 space-y-3">{[0, 1, 2].map((item) => <div key={item} className="bb-skeleton h-24" />)}</div>
        </div>
      </div>
    );
  }

  const unread = alerts.filter((alert) => !alert.read).length;
  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:py-10">
        <header className="bb-rise mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[2rem] font-semibold leading-tight tracking-[-0.02em]">{t("alertsAndStatus")}</h1>
            <p className="mt-2 text-[0.9375rem] text-muted">{unread ? `${unread} new · ` : ""}{t("alertsAndStatusDesc")}</p>
          </div>
          {unread > 0 && <button type="button" className="bb-action h-9 gap-2 px-3 text-sm" onClick={markAllRead}><CheckCheck className="size-4" aria-hidden="true" />Mark all as read</button>}
        </header>
        {actionStatus && (
          <p
            className={`mb-4 rounded-[var(--radius-control)] px-3.5 py-2.5 text-sm ${actionFailed ? "bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-[var(--color-danger)]" : "bg-surface"}`}
            role={actionFailed ? "alert" : "status"}
          >
            {actionStatus}
          </p>
        )}

        {alerts.length === 0 && failedJobs.length === 0 ? (
          <div className="bb-card flex flex-col items-center px-6 py-12 text-center">
            <AgentSprite agent="judge" state="idle" />
            <p className="mt-4 text-[0.9375rem] font-semibold">{t("allGoodState")}</p>
            <p className="mt-1 text-sm text-muted">{t("noAlertsSystem")}</p>
          </div>
        ) : (
          <div className="space-y-8">
            {alerts.length > 0 && (
              <section aria-label="Notifications">
                <ul className="bb-stagger space-y-2">
                  {alerts.map((a) => {
                    const look = noticeLook(a.type || "");
                    const Icon = look.Icon;
                    return (
                      <li key={a.id} className={`bb-notice ${a.read ? "" : "is-new"}`}>
                        <span className="bb-notice__icon" style={{ color: look.tone }} aria-hidden="true"><Icon className="size-[1.125rem]" /></span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                            <span>{look.label}</span>
                            {a.createdAt && <><span aria-hidden="true">·</span><time dateTime={a.createdAt}>{timeAgo(a.createdAt)}</time></>}
                            {!a.read && <span className="flex items-center gap-1.5 font-medium text-accent"><span className="bb-dot" aria-hidden="true" />New</span>}
                          </div>
                          <h3 className={`mt-0.5 text-[0.9375rem] ${a.read ? "font-medium" : "font-semibold"}`}>{a.title}</h3>
                          {a.description && <p className="mt-0.5 text-sm leading-6 text-muted">{a.description}</p>}
                        </div>
                        <a
                          href={appPath(a.actionUrl || "/activity")}
                          className="bb-action h-9 shrink-0 self-center px-3 text-sm"
                          onClick={(event) => {
                            event.preventDefault();
                            void markRead(a).finally(() => { window.location.href = appPath(a.actionUrl || "/activity"); });
                          }}
                        >
                          {a.action || "Open"}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {failedJobs.length > 0 && (
              <section aria-labelledby="failed-jobs">
                <h2 id="failed-jobs" className="mb-3 flex items-baseline gap-2 text-[0.9375rem] font-semibold">{t("failedJobsSection")}<span className="text-sm font-normal tabular-nums text-muted">{failedJobs.length}</span></h2>
                <ul className="divide-y divide-border rounded-[var(--radius-card)] border border-border bg-panel">
                  {failedJobs.map((j) => (
                    <li key={j.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3">
                      <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">
                          {jobLabel(j.type)}
                          <span className="ml-2 text-xs font-normal text-muted">#{j.id} · {timeAgo(j.created_at)}</span>
                          {j.status === "dead_letter" && <span className="bb-chip ml-2 !min-h-5 !px-2 !text-xs">gave up</span>}
                        </p>
                        {j.error_message && <p className="mt-1 line-clamp-2 text-sm leading-5 text-danger">{j.error_message}</p>}
                      </div>
                      <button
                        type="button"
                        className="bb-action h-8 gap-1.5 px-3 text-sm"
                        disabled={retryingJobId === j.id}
                        onClick={() => retryJob(j.id)}
                      >
                        <RotateCcw className="size-3.5" aria-hidden="true" />
                        {retryingJobId === j.id ? "Retrying..." : "Retry"}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

