"use client";

import { readResource } from "@/lib/read-resource";
import { OWNER_READ_MS } from "@/lib/use-owner-name";
import { forwardRef, useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { CircleAlert, CircleCheck, KeyRound, LogOut, Mail, ShieldCheck, UserRound, X } from "lucide-react";
import { appPath } from "@/contexts/workspace-context";
import { clearAuthenticatedSessionCache } from "@/lib/auth-session-cache";
import { readCsrf } from "@/lib/csrf";

export type MeUser = {
  id: number;
  email: string;
  displayName: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
};

/** The signed-in owner, or null. `reload` reads it again after a change. */
export function useOwner(apiUrl: string) {
  const [user, setUser] = useState<MeUser | null>(null);
  const [ready, setReady] = useState(false);
  const reload = useCallback(async () => {
    try {
      // The same timeout as the greeting of Home, so both share one request.
      const payload = await readResource<{ user?: MeUser }>(`${apiUrl}/api/v1/auth/me`, OWNER_READ_MS);
      setUser(payload.user ?? null);
    } catch {
      setUser(null);
    } finally {
      setReady(true);
    }
  }, [apiUrl]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { user, ready, reload };
}

type Topic = "profile" | "email" | "password" | "two-step" | "sessions";
type Outcome = { topic: Topic; ok: boolean; text: string };

/** The answer to the last action, shown in the part of the form where it was asked. */
function Result({ outcome, topic }: { outcome: Outcome | null; topic: Topic }) {
  const shown = outcome?.topic === topic ? outcome : null;
  return (
    <p
      role={shown && !shown.ok ? "alert" : "status"}
      className={shown ? `bb-account-result ${shown.ok ? "" : "is-error"}` : "sr-only"}
    >
      {shown && (shown.ok ? <CircleCheck className="size-4 shrink-0" aria-hidden="true" /> : <CircleAlert className="size-4 shrink-0" aria-hidden="true" />)}
      {shown?.text}
    </p>
  );
}

function Part({ icon, title, description, children }: { icon: ReactNode; title: string; description: string; children: ReactNode }) {
  return (
    <section className="bb-account-part">
      <div className="bb-account-part__head">
        <span className="bb-account-part__icon" aria-hidden="true">{icon}</span>
        <div className="min-w-0">
          <h3 className="text-[0.9375rem] font-semibold text-foreground">{title}</h3>
          <p className="mt-0.5 text-sm leading-6 text-muted">{description}</p>
        </div>
      </div>
      <div className="bb-account-part__body">{children}</div>
    </section>
  );
}

function Field({ label, hint, ...input }: { label: string; hint?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-foreground">{label}</label>
      <input id={id} className="bb-field mt-1.5 h-10" aria-describedby={hint ? `${id}-hint` : undefined} {...input} />
      {hint && <p id={`${id}-hint`} className="mt-1.5 text-xs leading-5 text-muted">{hint}</p>}
    </div>
  );
}

/** Every change to the owner account, each part with its own button and its own answer. */
export function AccountSettingsForm({ apiUrl, user, onChanged }: { apiUrl: string; user: MeUser; onChanged: () => void }) {
  const [displayName, setDisplayName] = useState(user.displayName || "");
  const [email, setEmail] = useState(user.email || "");
  const [emailPassword, setEmailPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [twoStepPassword, setTwoStepPassword] = useState("");
  const [busy, setBusy] = useState<Topic | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  useEffect(() => {
    setDisplayName(user.displayName || "");
    setEmail(user.email || "");
  }, [user]);

  async function run(topic: Topic, path: string, method: string, body: unknown, done: string, after?: () => void) {
    setBusy(topic);
    setOutcome(null);
    try {
      const response = await fetch(`${apiUrl}/api/v1/auth${path}`, {
        method,
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": readCsrf() },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "That did not work. Please try again.");
      after?.();
      setOutcome({ topic, ok: true, text: done });
      onChanged();
    } catch (error) {
      setOutcome({ topic, ok: false, text: error instanceof Error ? error.message : "That did not work. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  const submit = (action: () => void) => (event: FormEvent) => {
    event.preventDefault();
    if (!busy) action();
  };

  return (
    <div className="space-y-4">
      <Part icon={<UserRound className="size-4" />} title="Profile" description="The name BerryBrain greets you with.">
        <form className="space-y-3" onSubmit={submit(() => run("profile", "/me", "PATCH", { display_name: displayName }, "Profile saved."))}>
          <Field label="Display name" autoComplete="name" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          <div className="bb-account-actions">
            <button type="submit" disabled={busy !== null || !displayName.trim() || displayName === user.displayName} className="bb-action bb-action--primary h-10 px-4 text-sm font-semibold">
              {busy === "profile" ? "Saving…" : "Save profile"}
            </button>
          </div>
          <Result outcome={outcome} topic="profile" />
        </form>
      </Part>

      <Part icon={<Mail className="size-4" />} title="Email" description="Where sign-in codes and recovery messages go.">
        <form className="space-y-3" onSubmit={submit(() => run("email", "/change-email", "POST", { email, password: emailPassword }, "Email changed.", () => setEmailPassword("")))}>
          <Field label="Email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          <Field label="Current password" type="password" autoComplete="current-password" value={emailPassword} onChange={(event) => setEmailPassword(event.target.value)} hint="Needed to confirm that it is you." />
          <div className="bb-account-actions">
            <button type="submit" disabled={busy !== null || !email.trim() || !emailPassword} className="bb-action h-10 px-4 text-sm font-semibold">
              {busy === "email" ? "Changing…" : "Change email"}
            </button>
          </div>
          <Result outcome={outcome} topic="email" />
        </form>
      </Part>

      <Part icon={<KeyRound className="size-4" />} title="Password" description="Change it here; you stay signed in on this device.">
        <form
          className="space-y-3"
          onSubmit={submit(() => run("password", "/change-password", "POST", { current_password: currentPassword, new_password: newPassword }, "Password changed.", () => { setCurrentPassword(""); setNewPassword(""); }))}
        >
          <Field label="Current password" type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
          <Field label="New password" type="password" autoComplete="new-password" minLength={12} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} hint="At least 12 characters, with upper and lower case and a number." />
          <div className="bb-account-actions">
            <button type="submit" disabled={busy !== null || !currentPassword || !newPassword} className="bb-action h-10 px-4 text-sm font-semibold">
              {busy === "password" ? "Changing…" : "Change password"}
            </button>
          </div>
          <Result outcome={outcome} topic="password" />
        </form>
      </Part>

      <Part
        icon={<ShieldCheck className="size-4" />}
        title="Two-step verification"
        description="Each sign-in also asks for a code sent to your email."
      >
        <form
          className="space-y-3"
          onSubmit={submit(() => run("two-step", "/2fa", "POST", { password: twoStepPassword, enabled: !user.twoFactorEnabled }, user.twoFactorEnabled ? "Two-step verification is off." : "Two-step verification is on.", () => setTwoStepPassword("")))}
        >
          <p className="flex items-center gap-2 text-sm">
            <span className="bb-dot" style={{ color: user.twoFactorEnabled ? "var(--color-success)" : undefined }} aria-hidden="true" />
            {user.twoFactorEnabled ? "On" : "Off"}
          </p>
          <Field label="Current password" type="password" autoComplete="current-password" value={twoStepPassword} onChange={(event) => setTwoStepPassword(event.target.value)} />
          <div className="bb-account-actions">
            <button type="submit" disabled={busy !== null || !twoStepPassword} className="bb-action h-10 px-4 text-sm font-semibold">
              {busy === "two-step" ? "Saving…" : user.twoFactorEnabled ? "Turn off" : "Turn on"}
            </button>
          </div>
          <Result outcome={outcome} topic="two-step" />
        </form>
      </Part>

      <Part icon={<LogOut className="size-4" />} title="Sessions" description="Signs out this browser and every other device at once.">
        <div className="bb-account-actions">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() =>
              run("sessions", "/logout-all", "POST", {}, "Signed out everywhere.", () => {
                clearAuthenticatedSessionCache();
                window.location.href = appPath("/login");
              })
            }
            className="bb-action bb-action--danger h-10 px-4 text-sm font-semibold"
          >
            {busy === "sessions" ? "Signing out…" : "Sign out everywhere"}
          </button>
        </div>
        <Result outcome={outcome} topic="sessions" />
      </Part>

      <p className="px-1 text-xs leading-5 text-muted">
        This is the only account of this BerryBrain. Recovering its password, or removing it, is done on the machine itself, so a request from outside can never lock the owner out.{" "}
        <a href={appPath("/docs#account-recovery")} className="font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-current">
          How to recover the account
        </a>
      </p>
    </div>
  );
}

type DialogProps = { apiUrl: string; user: MeUser; onClose: () => void; onChanged: () => void };

/** The same settings, over the workspace. */
export const AccountSettingsDialog = forwardRef<HTMLDialogElement, DialogProps>(function AccountSettingsDialog(
  { apiUrl, user, onClose, onChanged },
  ref,
) {
  const titleId = useId();
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className="bb-dialog bb-dialog--md bb-native-dialog"
      onClick={(event) => {
        // A click on the dimmed area outside the box closes it.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="bb-dialog__head">
        <div className="min-w-0">
          <h2 id={titleId} className="bb-dialog__title">Account settings</h2>
          <p className="mt-0.5 truncate text-sm text-muted">{user.email || "Local owner"}</p>
        </div>
        <button type="button" onClick={onClose} className="bb-icon-button" aria-label="Close account settings">
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <div className="bb-dialog__body">
        <AccountSettingsForm apiUrl={apiUrl} user={user} onChanged={onChanged} />
      </div>
    </dialog>
  );
});
