"use client";

import { CircleAlert, Eye, EyeOff, LockKeyhole } from "lucide-react";
import berryMark from "../../../public/berry-mark.svg";
import packageMetadata from "../../../package.json";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { readCsrf } from "@/lib/csrf";
import { SupportContact } from "@/components/public-site/support-contact";
import { AccountSettingsForm, useOwner } from "@/components/account/account-settings";
import { GITHUB_URL, supportText } from "@/lib/support";
import { getApiUrl, appPath, appRoute } from "@/contexts/workspace-context";

export const APP_VERSION = process.env.NEXT_PUBLIC_BERRYBRAIN_VERSION || packageMetadata.version;

const legalContent: Record<string, { title: string; body: string[] }> = {
  security: {
    title: "Security model",
    body: [
      "BerryBrain uses single local owner setup, secure session cookies, CSRF protection, rate limits, progressive lockout, and security audit events.",
      "Passwords use Argon2id when the production dependency set is installed.",
      "Sensitive operations require an authenticated local owner session.",
      "Security controls are designed to resist high-rate and replayed requests from any interception tool. The system blocks behavior, not tool names.",
      "Recommended production settings include HTTPS-only secure cookies, restricted CORS origins, a strong session secret, and a reverse proxy that exposes only the web entrypoint publicly.",
    ],
  },
  privacy: {
    title: "Privacy",
    body: [
      "BerryBrain is local-first. User notes remain in the configured vault unless the user enables external providers.",
      "When cloud AI, email, or external enrichment is configured, BerryBrain records provider, model, purpose, status, and evidence so the user can understand what left the local system.",
      "Provider API keys are stored server-side, encrypted at rest, and masked in client responses.",
      "Account data is separated from note content. Security events may include timestamps, IP-derived request metadata, session state, and administrative actions needed to protect the service.",
      "Knowledge data is processed to build notes, concepts, graph edges, insights, and retrieval indexes. The product should never hide whether a result came from local processing or a configured external provider.",
      supportText("For privacy requests"),
    ],
  },
  "gdpr-lgpd": {
    title: "GDPR and LGPD",
    body: [
      "BerryBrain is designed around data minimization, transparency, and user-controlled processing. Notes and graph data are treated as personal knowledge data.",
      "Self-hosted operators control access, correction, export, and deletion of their local instance data. Local vault files remain under the operator's storage control.",
      "Processing purposes include local authentication, instance security, note indexing, graph construction, retrieval, insight generation, and optional provider integrations configured by the local owner.",
      "For LGPD and GDPR requests, include enough context to verify ownership. Do not include passwords, API keys, tokens, or private notes in email.",
      supportText("For privacy and data protection requests"),
    ],
  },
  terms: {
    title: "Terms",
    body: [
      "BerryBrain is a knowledge system for personal study, research, and note organization. Users are responsible for the material they store and process.",
      "The system may use local or configured cloud providers. Provider use must be configured by the local owner.",
      "Users should not store content they do not have the right to process. Automated insights, graph connections, and generated summaries are assistance outputs and should be reviewed before relying on them.",
      "Account misuse, abuse automation, credential stuffing, or attempts to bypass protective controls may lead to local lockout or instance restrictions.",
      supportText("For support and account requests"),
    ],
  },
  contact: {
    title: "Contact",
    body: [
      supportText("For support, privacy requests, or project questions"),
      "For a security problem, do not post the details in public: open an issue that asks for a private channel.",
      "Please do not send passwords, API keys, private notes, or recovery codes by email.",
      "For support, include the page, browser, approximate time, and what action failed. For security reports, include reproducible steps and impact without accessing data that is not yours.",
      "For privacy requests, include enough context for the self-hosted operator or maintainer to understand the request.",
    ],
  },
};

const footerGroups = [
  {
    title: "Product",
    links: [
      ["Overview", "/"],
      ["Docs & FAQ", "/docs"],
      ["FAQ", "/docs#faq"],
      ["Open BerryBrain", "/brain"],
      ["GitHub", GITHUB_URL],
      ["♥ Donate", "https://ko-fi.com/berrybrain"],
    ],
  },
  {
    title: "Trust",
    links: [
      ["Security", "legal:security"],
      ["Privacy", "legal:privacy"],
      ["GDPR/LGPD", "legal:gdpr-lgpd"],
    ],
  },
  {
    title: "Company",
    links: [
      ["Terms", "legal:terms"],
      ["Contact", "legal:contact"],
    ],
  },
] as const;

function LegalModal({ open, onClose }: { open: string | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const content = open ? legalContent[open] : null;

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && content) {
      if (!el.open) el.showModal();
    } else {
      if (el.open) el.close();
    }
  }, [open, content]);

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="m-auto w-full max-w-2xl rounded-lg border border-border bg-panel p-0 backdrop:bg-black/50"
    >
      {content && (
        <div className="max-h-[70vh] overflow-y-auto p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold tracking-tight">{content.title}</h2>
            <button onClick={onClose} className="rounded-md p-1 text-muted hover:text-foreground">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="size-5">
                <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
              </svg>
            </button>
          </div>
          <div className="mt-5 space-y-4 text-sm leading-7 text-muted">
            {content.body.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        </div>
      )}
    </dialog>
  );
}

type PublicAccessState = "checking" | "setup" | "configured" | "authenticated";

type PublicAccessValue = {
  state: PublicAccessState;
  loggingOut: boolean;
  logout: () => Promise<void>;
};

const PublicAccessContext = createContext<PublicAccessValue>({
  state: "checking",
  loggingOut: false,
  logout: async () => undefined,
});

export function usePublicAccess() {
  return useContext(PublicAccessContext);
}

export function PublicShell({
  children,
  berry = true,
}: Readonly<{
  children: React.ReactNode;
  berry?: boolean;
}>) {
  const [modal, setModal] = useState<string | null>(null);
  const [accessState, setAccessState] = useState<PublicAccessState>("checking");
  const [loggingOut, setLoggingOut] = useState(false);
  const apiUrl = getApiUrl();
  const openModal = useCallback((key: string) => setModal(key), []);
  const closeModal = useCallback(() => setModal(null), []);

  useEffect(() => {
    let alive = true;
    async function loadAccess() {
      try {
        const setupResponse = await fetch(`${apiUrl}/api/v1/setup/status`, {
          credentials: "include",
        });
        if (!setupResponse.ok) throw new Error("Setup status unavailable");
        const setup = await setupResponse.json();
        if (!alive) return;
        if (setup.needsSetup) {
          setAccessState("setup");
          return;
        }
        const meResponse = await fetch(`${apiUrl}/api/v1/auth/me`, {
          credentials: "include",
        });
        if (alive) setAccessState(meResponse.ok ? "authenticated" : "configured");
      } catch {
        if (alive) setAccessState("configured");
      }
    }
    loadAccess();
    return () => {
      alive = false;
    };
  }, [apiUrl]);

  const logout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await fetch(`${apiUrl}/api/v1/auth/logout`, {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": readCsrf() },
      });
    } finally {
      window.location.href = appPath("/");
    }
  }, [apiUrl]);

  return (
    <PublicAccessContext.Provider value={{ state: accessState, loggingOut, logout }}>
      <>
        <main className="isolate flex min-h-screen flex-col overflow-x-clip bg-background text-foreground">
          {berry && <div className="bb-page-berry" aria-hidden="true" />}
          <header className="sticky top-0 z-40 border-b border-border/80 bg-background/95 backdrop-blur">
            {/* 72 px plus the border: the screens of the landing page leave exactly this height (--bb-landing-header). */}
            <div className="mx-auto flex h-[72px] w-full max-w-7xl items-center justify-between gap-4 px-5 md:px-8">
              <a href={appPath("/")} aria-label="BerryBrain home" className="bb-public-brand">
                {/* eslint-disable-next-line @next/next/no-img-element -- a small vector mark, no optimization to do */}
                <img src={berryMark.src} alt="" width={40} height={41} className="size-10" />
                <span className="bb-public-brand__name" aria-hidden="true">
                  <span className="text-[var(--color-brand-text)]">Berry</span>Brain
                </span>
              </a>
              <div className="flex items-center gap-2">
                {/* The way in is shown at once; the check only adds Logout, or turns it into Setup on a first run. */}
                {accessState === "checking" && <span className="sr-only" role="status" aria-label="Checking access" />}
                {accessState === "setup" ? (
                  <a href={appPath("/setup")} className="bb-action bb-action--primary inline-flex px-3.5 py-2 text-xs font-semibold">
                    Setup
                  </a>
                ) : (
                  <a href={appPath("/brain")} aria-label="Open BerryBrain" className="bb-action bb-action--primary inline-flex px-3.5 py-2 text-xs font-semibold" style={{ gap: 0 }}>
                    Open<span className="hidden sm:inline">&nbsp;BerryBrain</span>
                  </a>
                )}
                {accessState === "authenticated" && (
                  <button
                    type="button"
                    onClick={logout}
                    disabled={loggingOut}
                    className="bb-action inline-flex px-3 py-2 text-xs font-semibold"
                  >
                    {loggingOut ? "Signing out..." : "Logout"}
                  </button>
                )}
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  aria-label="GitHub"
                  className="bb-action inline-flex items-center gap-2 px-2.5 py-2 text-xs font-semibold sm:px-3"
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" className="size-4" aria-hidden="true">
                    <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2c-3.2.7-3.88-1.54-3.88-1.54-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
                  </svg>
                  <span className="hidden sm:inline">GitHub</span>
                </a>
              </div>
            </div>
          </header>
          {/* Short pages still put the footer at the bottom of the window. */}
          <div className="flex-1">{children}</div>
          <Footer onOpenModal={openModal} />
          <LegalModal open={modal} onClose={closeModal} />
        </main>
      </>
    </PublicAccessContext.Provider>
  );
}

function safeNext(): string {
  const n = new URLSearchParams(window.location.search).get("next");
  return appPath(n && n.startsWith("/") && !n.startsWith("//") ? appRoute(n) : "/brain");
}

type AuthApiResponse = {
  challengeId?: string;
  detail?: string;
  email?: string;
  status?: string;
};

async function readAuthApiResponse(response: Response): Promise<AuthApiResponse> {
  const body = await response.text();
  const contentType = response.headers.get("content-type") || "";
  if (!body.trim() || !contentType.toLowerCase().includes("application/json")) {
    if (response.status >= 500) {
      throw new Error("BerryBrain is temporarily unavailable. Retry in a moment.");
    }
    throw new Error(`BerryBrain returned an invalid response (${response.status}).`);
  }
  try {
    return JSON.parse(body) as AuthApiResponse;
  } catch {
    throw new Error("BerryBrain returned an invalid response. Retry in a moment.");
  }
}

export function AuthPage() {
  const apiUrl = getApiUrl();
  const [email, setEmail] = useState(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("email") || "";
  });
  const [password, setPassword] = useState("");
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [otp, setOtp] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [awaitingCode, setAwaitingCode] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  /** A failed step is shown as an error; the other messages are plain information. */
  const [statusIsError, setStatusIsError] = useState(false);
  const showError = (error: unknown, fallback: string) => {
    setStatusIsError(true);
    setStatus(error instanceof Error ? error.message : fallback);
  };

  async function submit() {
    setBusy(true);
    setStatus("");
    setStatusIsError(false);
    try {
      const endpoint = "/api/v1/auth/login";
      const response = await fetch(`${apiUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, password, remember_me: keepSignedIn }),
      });
      const data = await readAuthApiResponse(response);
      if (!response.ok) throw new Error(data.detail || "Authentication failed");
      if (data.status === "authenticated") {
        window.location.href = safeNext();
        return;
      }
      if (data.challengeId) setChallengeId(data.challengeId);
      if (data.email) setEmail(data.email);
      if (data.status === "verification_required" || data.status === "2fa_required" || data.challengeId) {
        setAwaitingCode(true);
      }
      setStatus(data.status || "Check your email for the next step.");
    } catch (error) {
      showError(error, "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode() {
    setBusy(true);
    setStatus("");
    setStatusIsError(false);
    try {
      const endpoint = "/api/v1/auth/verify-2fa";
      const response = await fetch(`${apiUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, code: otp, challenge_id: challengeId, remember_me: keepSignedIn }),
      });
      const data = await readAuthApiResponse(response);
      if (!response.ok) throw new Error(data.detail || "Invalid code");
      window.location.href = safeNext();
    } catch (error) {
      showError(error, "Invalid code");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicShell>
      <section className="mx-auto grid w-full max-w-5xl gap-6 px-5 py-8 md:grid-cols-[0.9fr_1fr] md:gap-8 md:px-6 md:py-16">
        <div className="bb-rise md:pt-6">
          {/* eslint-disable-next-line @next/next/no-img-element -- a small vector mark, no optimization to do */}
          <img src={berryMark.src} alt="" width={48} height={49} className="hidden size-12 md:block" />
          <p className="text-sm font-medium text-[var(--color-brand-text)] md:mt-6">Welcome back</p>
          <h1 className="mt-2 text-[2rem] font-semibold leading-tight tracking-tight">Sign in to this local instance.</h1>
          <p className="mt-3 max-w-sm text-[0.9375rem] leading-7 text-muted md:mt-4">
            One owner account guards this BerryBrain. Your notes and your graph stay on this machine.
          </p>
          <p className="mt-6 hidden max-w-sm items-start gap-2.5 text-xs leading-5 text-muted md:flex">
            <LockKeyhole className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            Secure cookies, CSRF protection, rate limits, lockout after repeated failures, and an audit log of every sign-in.
          </p>
        </div>
        <form
          className="bb-card bb-card--elevated bb-rise p-6 sm:p-8"
          noValidate
          onSubmit={(event) => {
            // Enter sends the step on screen, as the main button of that step would.
            event.preventDefault();
            if (busy) return;
            if (awaitingCode) { if (otp) void verifyCode(); }
            else if (email.trim() && password.trim()) void submit();
          }}
        >
          <label htmlFor="owner-identifier" className="block text-sm font-medium text-foreground">
            Username or owner email
          </label>
          <input
            id="owner-identifier"
            required
            autoComplete="username"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="bb-field mt-2 h-11"
            placeholder="admin"
            type="text"
          />
          <label htmlFor="owner-password" className="mt-5 block text-sm font-medium text-foreground">
            Password
          </label>
          <div className="relative mt-2">
            <input
              id="owner-password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="bb-field h-11 pr-12"
              type={showPassword ? "text" : "password"}
            />
            <button
              type="button"
              className="bb-icon-button absolute right-1 top-1/2 -translate-y-1/2"
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((shown) => !shown)}
            >
              {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
            </button>
          </div>
          <label className="mt-5 flex min-h-6 cursor-pointer items-center gap-2.5 text-sm text-muted">
              <input
                checked={keepSignedIn}
                onChange={(event) => setKeepSignedIn(event.target.checked)}
                type="checkbox"
                className="size-4 accent-[var(--color-accent)]"
              />
              Keep me signed in on this device
            </label>
          <button
            disabled={busy || !email.trim() || !password.trim()}
            type={awaitingCode ? "button" : "submit"}
            onClick={awaitingCode ? submit : undefined}
            className={`bb-action ${awaitingCode ? "" : "bb-action--primary"} mt-6 h-11 w-full justify-center px-4 text-sm font-semibold`}
          >
            {busy && !awaitingCode ? "Signing in…" : "Continue"}
          </button>
          {awaitingCode && (
            <div className="bb-rise mt-5 rounded-[var(--radius-control)] border border-border bg-surface p-4">
              <label htmlFor="owner-code" className="block text-sm font-medium text-foreground">Email security code</label>
              <input
                id="owner-code"
                value={otp}
                onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 12))}
                className="bb-field mt-2 h-11 tracking-[0.3em] tabular-nums"
                placeholder="000000"
                inputMode="numeric"
                autoComplete="one-time-code"
              />
              <button
                disabled={busy || !otp}
                type="submit"
                className="bb-action bb-action--primary mt-3 h-11 w-full justify-center px-4 text-sm font-semibold"
              >
                {busy ? "Checking…" : "Verify code"}
              </button>
            </div>
          )}

          <p
            role={statusIsError ? "alert" : "status"}
            aria-live={statusIsError ? "assertive" : "polite"}
            className={status ? `bb-rise mt-4 flex items-start gap-2 rounded-[var(--radius-control)] px-3 py-2.5 text-sm leading-5 ${statusIsError ? "bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] text-[var(--color-danger)]" : "bg-surface text-foreground"}` : "sr-only"}
          >
            {statusIsError && <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
            {status}
          </p>
          <p className="mt-5 border-t border-border pt-4 text-xs leading-5 text-muted">
            Forgot the password? The owner resets it on the server that runs BerryBrain:{" "}
            <a className="font-medium text-foreground underline underline-offset-2" href={appPath("/docs#account-recovery")}>see account recovery</a>.
          </p>
        </form>
      </section>
    </PublicShell>
  );
}

export function LegalPage({
  title,
  children,
}: Readonly<{
  title: string;
  children: React.ReactNode;
}>) {
  return (
    <PublicShell>
      <section className="mx-auto w-full max-w-3xl px-6 py-12">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        <div className="mt-6 space-y-5 text-sm leading-7 text-muted">{children}</div>
      </section>
    </PublicShell>
  );
}

export function AccountSettingsPage() {
  const apiUrl = getApiUrl();
  const { user, ready, reload } = useOwner(apiUrl);
  const name = user?.displayName || user?.email || "";
  return (
    <PublicShell>
      <section className="mx-auto w-full max-w-5xl px-5 py-10 md:px-6 md:py-14">
        <header className="bb-rise max-w-2xl">
          <p className="text-sm font-medium text-[var(--color-brand-text)]">Account</p>
          <h1 className="mt-2 text-[2rem] font-semibold leading-tight tracking-tight">Control identity, privacy, and security.</h1>
          <p className="mt-3 text-[0.9375rem] leading-7 text-muted">
            How you sign in, and who can open this BerryBrain. These settings live apart from your notes.
          </p>
        </header>
        {!ready ? (
          <div className="mt-8 grid gap-6 md:grid-cols-[16rem_1fr]" aria-busy="true" aria-label="Loading account">
            <div className="bb-skeleton h-48" />
            <div className="space-y-4">{[0, 1, 2].map((key) => <div key={key} className="bb-skeleton h-40" />)}</div>
          </div>
        ) : !user ? (
          <div className="bb-card bb-rise mt-8 flex max-w-xl flex-col items-start gap-4 p-6">
            <div>
              <h2 className="text-lg font-semibold">Sign in to manage your account</h2>
              <p className="mt-1 text-sm leading-6 text-muted">Your profile, password and sessions are here once you are signed in.</p>
            </div>
            <a href={appPath(`/login?next=${encodeURIComponent("/account")}`)} className="bb-action bb-action--primary h-11 px-5 text-sm font-semibold">
              Sign in
            </a>
          </div>
        ) : (
          <div className="mt-8 grid items-start gap-6 md:grid-cols-[16rem_1fr]">
            <aside className="bb-card bb-rise p-5 md:sticky md:top-24">
              <span className="grid size-12 place-items-center rounded-full bg-[var(--color-accent-soft)] text-lg font-semibold text-[var(--color-accent-ink)]" aria-hidden="true">
                {name.slice(0, 1).toUpperCase()}
              </span>
              <p className="mt-3 truncate font-semibold">{user.displayName || "Owner"}</p>
              <p className="truncate text-sm text-muted">{user.email}</p>
              <ul className="mt-4 space-y-1.5 text-sm text-muted">
                <li className="flex items-center gap-2">
                  <span className="bb-dot" style={{ color: user.emailVerified ? "var(--color-success)" : undefined }} aria-hidden="true" />
                  Email {user.emailVerified ? "verified" : "not verified"}
                </li>
                <li className="flex items-center gap-2">
                  <span className="bb-dot" style={{ color: user.twoFactorEnabled ? "var(--color-success)" : undefined }} aria-hidden="true" />
                  Two-step verification {user.twoFactorEnabled ? "on" : "off"}
                </li>
              </ul>
              <div className="mt-5 flex flex-col gap-2 border-t border-border pt-4 text-sm">
                <a href={appPath("/privacy")} className="text-muted hover:text-foreground">How your data is handled</a>
                <a href={appPath("/security")} className="text-muted hover:text-foreground">How the account is protected</a>
              </div>
            </aside>
            <div className="bb-rise" style={{ ["--i" as string]: 1 }}>
              <AccountSettingsForm apiUrl={apiUrl} user={user} onChanged={reload} />
            </div>
          </div>
        )}
      </section>
    </PublicShell>
  );
}

function Footer({ onOpenModal }: { onOpenModal: (key: string) => void }) {
  return (
    <footer className="border-t border-border bg-panel/60">
      <div className="mx-auto grid w-full max-w-7xl gap-8 px-5 py-10 md:grid-cols-[1.1fr_2fr] md:px-8">
        <div>
          <p className="bb-public-brand !m-0 !min-h-0 !p-0">
            {/* eslint-disable-next-line @next/next/no-img-element -- a small vector mark, no optimization to do */}
            <img src={berryMark.src} alt="" width={40} height={41} className="size-10" />
            <span className="bb-public-brand__name">
              <span className="text-[var(--color-brand-text)]">Berry</span>Brain
            </span>
          </p>
          <p className="mt-4 max-w-sm text-sm leading-6 text-muted">
            Self-hosted knowledge workspace built on the BerryBrain Architecture, keeping Markdown sources inspectable and
            RAG indexes consistent over time.
          </p>
          <p className="mt-4 text-xs text-muted">BerryBrain v{APP_VERSION} · Self-hosted · Non-commercial license</p>
          <p className="mt-2 text-xs text-muted">
            Questions or problems? <SupportContact capital />.
          </p>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="GitHub repository"
            className="mt-4 inline-flex size-9 items-center justify-center rounded-md border border-border text-muted transition-colors hover:bg-surface hover:text-foreground"
          >
            <svg viewBox="0 0 24 24" fill="currentColor" className="size-5" aria-hidden="true">
              <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2c-3.2.7-3.88-1.54-3.88-1.54-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
            </svg>
          </a>
        </div>
        <div className="grid gap-6 sm:grid-cols-3">
          {footerGroups.map((group) => (
            <div key={group.title}>
              <h3 className="text-xs font-semibold tracking-[0.14em] text-muted">{group.title}</h3>
              <ul className="mt-3 space-y-2">
                {group.links.map(([label, href]) => (
                  <li key={href}>
                    {href.startsWith("legal:") ? (
                      <button onClick={() => onOpenModal(href.slice(6))} className="text-sm text-muted hover:text-foreground">
                        {label}
                      </button>
                    ) : href.startsWith("http") ? (
                      <a href={href} target="_blank" rel="noreferrer" className="text-sm text-muted hover:text-foreground">
                        {label}
                      </a>
                    ) : (
                      <a href={appPath(href)} className="text-sm text-muted hover:text-foreground">
                        {label}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </footer>
  );
}
