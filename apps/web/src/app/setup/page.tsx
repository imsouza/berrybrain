"use client";

import { useEffect, useId, useState } from "react";
import { CircleAlert } from "lucide-react";
import berryMark from "../../../public/berry-mark.svg";
import { PublicShell } from "@/components/public-site/public-pages";
import { appPath, getApiUrl } from "@/contexts/workspace-context";

function passwordError(password: string): string {
  if (password.length < 12) return "Use at least 12 characters.";
  if (password.toLowerCase() === password || password.toUpperCase() === password) {
    return "Mix upper and lower case letters.";
  }
  if (!/\d/.test(password)) return "Include at least one number.";
  return "";
}

export default function SetupPage() {
  const apiUrl = getApiUrl();
  const [checking, setChecking] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(true);
  const [ownerEmail, setOwnerEmail] = useState("owner@local.berrybrain");
  const [ownerUsername, setOwnerUsername] = useState("admin");
  const [displayName, setDisplayName] = useState("Local Owner");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch(`${apiUrl}/api/v1/setup/status`, { credentials: "include" })
      .then((response) => response.json())
      .then((data) => {
        if (!alive) return;
        setNeedsSetup(Boolean(data.needsSetup));
        setOwnerEmail(data.adminEmail || "owner@local.berrybrain");
        setOwnerUsername(data.ownerUsername || "admin");
      })
      .catch(() => setStatus("API unavailable. Check the self-hosted backend."))
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, [apiUrl]);

  async function submit() {
    setStatus("");
    const error = passwordError(password);
    if (error) {
      setStatus(error);
      return;
    }
    if (password !== confirm) {
      setStatus("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`${apiUrl}/api/v1/setup/admin`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, display_name: displayName }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not configure this instance.");
      window.location.href = appPath("/brain");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not configure this instance.");
    } finally {
      setBusy(false);
    }
  }

  const field = useId();
  return (
    <PublicShell>
      <div className="grid min-h-[calc(100dvh-8rem)] place-items-center px-5 py-10 md:py-14">
        <section className="bb-card bb-card--elevated bb-rise w-full max-w-md p-6 sm:p-8">
          {/* eslint-disable-next-line @next/next/no-img-element -- a small vector mark, no optimization to do */}
          <img src={berryMark.src} alt="" width={40} height={41} className="size-10" />
          <p className="mt-5 text-sm font-medium text-[var(--color-brand-text)]">Self-hosted setup</p>
          <h1 className="mt-1.5 text-2xl font-semibold tracking-tight">Create the local owner account</h1>
          <p className="mt-2 text-sm leading-6 text-muted">
            The single account of this BerryBrain. It lives on this machine; no central account is created.
          </p>
          {checking ? (
            <div className="mt-6 space-y-3" role="status" aria-label="Checking instance">
              {[0, 1, 2].map((key) => <div key={key} className="bb-skeleton h-11" />)}
            </div>
          ) : !needsSetup ? (
            <div className="mt-6 rounded-[var(--radius-control)] bg-surface p-4">
              <p className="text-sm text-foreground">This instance is already configured.</p>
              <p className="mt-1 text-sm text-muted">Sign in with the owner account to continue.</p>
              <a href={appPath("/login")} className="bb-action bb-action--primary mt-4 h-10 px-5 text-sm font-semibold">
                Sign in
              </a>
            </div>
          ) : (
            <form
              className="mt-6 space-y-4"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy && password && confirm) void submit();
              }}
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor={`${field}-user`} className="block text-sm font-medium text-foreground">Login username</label>
                  <input id={`${field}-user`} readOnly value={ownerUsername} className="bb-field mt-1.5 h-10 text-muted" />
                </div>
                <div>
                  <label htmlFor={`${field}-email`} className="block text-sm font-medium text-foreground">Owner email</label>
                  <input id={`${field}-email`} readOnly value={ownerEmail} className="bb-field mt-1.5 h-10 text-muted" />
                </div>
              </div>
              <p className="-mt-2 text-xs leading-5 text-muted">Set by BERRYBRAIN_OWNER_USERNAME before setup.</p>
              <div>
                <label htmlFor={`${field}-name`} className="block text-sm font-medium text-foreground">Display name</label>
                <input id={`${field}-name`} autoComplete="name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} className="bb-field mt-1.5 h-10" />
              </div>
              <div>
                <label htmlFor={`${field}-password`} className="block text-sm font-medium text-foreground">Password</label>
                <input
                  id={`${field}-password`}
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="bb-field mt-1.5 h-10"
                  placeholder="At least 12 characters"
                  aria-describedby={`${field}-rule`}
                />
                <p id={`${field}-rule`} className="mt-1.5 text-xs leading-5 text-muted">At least 12 characters, with upper and lower case and a number.</p>
              </div>
              <div>
                <label htmlFor={`${field}-confirm`} className="block text-sm font-medium text-foreground">Confirm password</label>
                <input
                  id={`${field}-confirm`}
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  className="bb-field mt-1.5 h-10"
                  placeholder="Repeat the password"
                />
              </div>
              <button type="submit" disabled={busy || !password || !confirm} className="bb-action bb-action--primary h-11 w-full px-4 text-sm font-semibold">
                {busy ? "Configuring…" : "Configure local account"}
              </button>
              <p role="alert" className={status ? "flex items-start gap-2 rounded-[var(--radius-control)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2.5 text-sm leading-5 text-[var(--color-danger)]" : "sr-only"}>
                {status && <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
                {status}
              </p>
            </form>
          )}
        </section>
      </div>
    </PublicShell>
  );
}
