"use client";

import { useEffect, useState } from "react";
import { CheckCheck, X } from "lucide-react";
import { apiFetch, appPath } from "@/contexts/workspace-context";
import { readResource } from "@/lib/read-resource";
import { timeAgo } from "@/lib/dates";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { noticeLook } from "@/components/notices/notice-look";

type Alert = {
  id: number;
  type: string;
  title: string;
  description: string;
  action: string;
  actionUrl?: string | null;
  read: boolean;
  createdAt?: string | null;
};

type Props = {
  open: boolean;
  onClose: () => void;
  apiUrl: string;
};

/** The latest notifications over the workspace; the full list is on the Notifications page. */
export function NotificationsPopover({ open, onClose, apiUrl }: Props) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (!open) return;
    if (apiUrl === "__demo__") {
      setAlerts([]);
      setLoading(false);
      return;
    }

    let cancelled = false;

    async function load() {
      try {
        const data = await readResource(`${apiUrl}/api/v1/notifications?limit=30`);
        if (!cancelled) {
          setAlerts(data.notifications || []);
          setUnreadCount(data.unreadCount || 0);
        }
      } catch {}
      if (!cancelled) setLoading(false);
    }

    load();
    const timer = setInterval(load, 30000);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);

    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, apiUrl, onClose]);

  const handleAction = async (alert: Alert) => {
    const response = await apiFetch(`${apiUrl}/api/v1/notifications/${alert.id}/read`, { method: "POST" }).catch(() => null);
    if (response?.ok) window.dispatchEvent(new Event("bb:notifications-changed"));
    const destination = alert.actionUrl || "/activity";
    window.location.href = destination.startsWith("/") ? appPath(destination) : destination;
    onClose();
  };

  const markAllRead = async () => {
    setError("");
    const response = await apiFetch(`${apiUrl}/api/v1/notifications/read-all`, { method: "POST" }).catch(() => null);
    if (!response?.ok) { setError("Could not mark notifications as read. Try again."); return; }
    setAlerts((items) => items.map((item) => ({ ...item, read: true })));
    setUnreadCount(0);
    window.dispatchEvent(new Event("bb:notifications-changed"));
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[10vh]">
      <div
        className="bb-overlay-backdrop absolute inset-0"
        aria-hidden="true"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      />
      <div role="dialog" aria-modal="true" aria-labelledby="bb-notices-title" className="bb-popover relative z-50 flex max-h-[min(72vh,36rem)] w-full max-w-[25rem] flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 id="bb-notices-title" className="flex items-baseline gap-2 text-[0.9375rem] font-semibold">
            Notifications <span className="text-xs font-normal tabular-nums text-muted">{unreadCount} unread</span>
          </h2>
          <button className="bb-icon-button" onClick={onClose} aria-label="Close notifications">
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain">
          {loading ? (
            <div className="space-y-2 p-3" aria-busy="true" aria-label="Loading notifications">
              {[0, 1, 2].map((key) => <div key={key} className="bb-skeleton h-16" />)}
            </div>
          ) : alerts.length === 0 ? (
            <div className="flex flex-col items-center px-6 py-10 text-center">
              <AgentSprite agent="judge" state="idle" compact className="!h-12 !w-10" />
              <p className="mt-3 text-sm font-semibold">All clear</p>
              <p className="mt-0.5 text-xs text-muted">Nothing needs you right now.</p>
            </div>
          ) : (
            <ul className="space-y-1 p-2">
              {alerts.map((a, i) => {
                const look = noticeLook(a.type || "");
                const Icon = look.Icon;
                return (
                  <li key={a.id || i}>
                    <button className={`bb-notice-row ${a.read ? "" : "is-new"}`} onClick={() => handleAction(a)}>
                      <span className="bb-notice__icon !size-8" style={{ color: look.tone }} aria-hidden="true"><Icon className="size-4" /></span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-xs text-muted">
                          {look.label}
                          {a.createdAt && <><span aria-hidden="true">·</span><time dateTime={a.createdAt}>{timeAgo(a.createdAt)}</time></>}
                          {!a.read && <span className="bb-dot ml-auto" style={{ color: "var(--color-accent)" }} aria-label="New" />}
                        </span>
                        <span className={`mt-0.5 block text-sm ${a.read ? "font-medium" : "font-semibold"}`}>{a.title}</span>
                        {a.description && <span className="mt-0.5 line-clamp-2 block text-xs leading-5 text-muted">{a.description}</span>}
                        <span className="mt-1 block text-xs font-medium text-[var(--color-accent-ink)]">{a.action || "Open"} →</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border p-2.5">
          {error && <p role="alert" className="basis-full px-1 pb-1 text-xs text-danger">{error}</p>}
          <a href={appPath("/notifications")} className="bb-action h-9 flex-1 px-3 text-sm" onClick={onClose}>
            See all
          </a>
          <button className="bb-action h-9 flex-1 gap-2 px-3 text-sm font-medium" onClick={markAllRead} disabled={unreadCount === 0}>
            <CheckCheck className="size-4" aria-hidden="true" />
            Mark all as read
          </button>
        </div>
      </div>
    </div>
  );
}
