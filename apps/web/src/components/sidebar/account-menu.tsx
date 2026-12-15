"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, CircleUserRound, LogOut, Settings } from "lucide-react";

import { getApiUrl, appPath } from "@/contexts/workspace-context";
import { clearAuthenticatedSessionCache } from "@/lib/auth-session-cache";
import { readCsrf } from "@/lib/csrf";
import { AccountSettingsDialog, useOwner } from "@/components/account/account-settings";

/** The owner's menu at the foot of the sidebar: settings, switch account, sign out. */
export function AccountMenu() {
  const apiUrl = getApiUrl();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { user, reload } = useOwner(apiUrl);
  const [open, setOpen] = useState(false);
  /** Where the menu opens, in the window: the sidebar clips anything that leaves it. */
  const [place, setPlace] = useState<{ left: number; bottom: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    menuRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  const logout = useCallback(
    async (destination: string) => {
      try {
        await fetch(`${apiUrl}/api/v1/auth/logout`, {
          method: "POST",
          credentials: "include",
          headers: { "X-CSRF-Token": readCsrf() },
        });
      } catch {
        // Navigation still moves the user to the expected account boundary.
      } finally {
        clearAuthenticatedSessionCache();
        window.location.href = appPath(destination);
      }
    },
    [apiUrl],
  );

  if (!user) {
    return (
      <button className="bb-icon-button" onClick={() => (window.location.href = appPath("/login"))} aria-label="Login">
        <CircleUserRound className="size-4" aria-hidden="true" />
      </button>
    );
  }

  const name = user.displayName || user.email;
  return (
    <div className="relative">
      <button
        className="bb-icon-button"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setPlace({ left: Math.max(8, Math.min(box.left - 8, window.innerWidth - 232)), bottom: window.innerHeight - box.top + 8 });
          setOpen((value) => !value);
        }}
        aria-label="Account"
        aria-haspopup="menu"
        aria-expanded={open}
        title={name}
      >
        <CircleUserRound className="size-4" aria-hidden="true" />
      </button>
      {open && createPortal(
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden="true" />
          <div ref={menuRef} role="menu" aria-label="Account" className="bb-popover fixed z-50 w-56 p-1.5" style={place ?? undefined}>
            <div className="px-2.5 pb-2 pt-1.5">
              <p className="truncate text-sm font-medium text-foreground">{user.displayName || "Owner"}</p>
              <p className="truncate text-xs text-muted">{user.email}</p>
            </div>
            <button
              role="menuitem"
              className="bb-menu-item"
              onClick={() => {
                setOpen(false);
                dialogRef.current?.showModal();
              }}
            >
              <Settings className="size-4" aria-hidden="true" />
              Account settings
            </button>
            <button role="menuitem" className="bb-menu-item" onClick={() => logout("/login")}>
              <ArrowLeftRight className="size-4" aria-hidden="true" />
              Switch account
            </button>
            <button role="menuitem" className="bb-menu-item bb-menu-item--danger" onClick={() => logout("/")}>
              <LogOut className="size-4" aria-hidden="true" />
              Sign out
            </button>
          </div>
        </>,
        document.body,
      )}
      <AccountSettingsDialog
        ref={dialogRef}
        apiUrl={apiUrl}
        user={user}
        onClose={() => dialogRef.current?.close()}
        onChanged={reload}
      />
    </div>
  );
}
