"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { apiFetch, getApiUrl } from "@/contexts/workspace-context";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { useDialog } from "@/lib/use-dialog";

type MeResponse = {
  user?: { email?: string; displayName?: string };
  isAdmin?: boolean;
};

type BootstrapResponse = {
  configurationGate?: { required?: boolean; valid?: boolean };
};

type TourStep = {
  /** The berry that presents this step. */
  agent: string;
  title: string;
  eyebrow: string;
  body: string;
  bullets: string[];
};

const STEPS: TourStep[] = [
  {
    agent: "reader",
    eyebrow: "Start",
    title: "Capture first, organize later.",
    body: "BerryBrain starts from plain Markdown notes. Write quickly, link ideas with [[note links]], and let the system build structure around your material.",
    bullets: ["Use New note or Ctrl+K to create notes.", "Drafts are saved in the vault as real files.", "Your note language and wording stay untouched."],
  },
  {
    agent: "concepts",
    eyebrow: "Autopilot",
    title: "Watch the pipeline instead of guessing.",
    body: "After notes change, jobs parse, classify, extract concepts, build embeddings, find connections, and expand the graph.",
    bullets: ["Open Monitor to inspect queued and failed jobs.", "Use Activity for a readable history.", "Use Scan vault after importing files externally."],
  },
  {
    agent: "cartographer",
    eyebrow: "Graph",
    title: "Use the graph as the working map.",
    body: "The graph is where notes, concepts, entities, topics, gaps, and insights become inspectable.",
    bullets: ["Ask the graph a question from the top bar.", "Click a node to review evidence and actions.", "Confirm good nodes and ignore weak suggestions."],
  },
  {
    agent: "insight",
    eyebrow: "Insights",
    title: "Turn evidence into next actions.",
    body: "Insights surface gaps, patterns, hypotheses, and possible contradictions grounded in graph evidence.",
    bullets: ["Inspect confidence before applying.", "Create notes from useful insights.", "Ignore low-value suggestions to keep the graph clean."],
  },
  {
    agent: "judge",
    eyebrow: "Account",
    title: "Keep identity and sessions under control.",
    body: "Account settings let the local owner update profile data, change password, and revoke sessions.",
    bullets: ["Use the account button in the sidebar.", "Logout and sensitive updates require CSRF-protected requests.", "Danger operations stay behind authenticated owner controls."],
  },
];

export function OnboardingModal({
  demo = false,
  open,
  onOpenChange,
}: {
  demo?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [step, setStep] = useState(0);
  const [onboardingCompleted, setOnboardingCompleted] = useState<boolean | null>(null);
  const [configurationRequired, setConfigurationRequired] = useState(true);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusError, setStatusError] = useState("");
  const windowRef = useRef<HTMLElement>(null);

  const loadStatus = useCallback(async (openWhenIncomplete: boolean) => {
    if (demo) return;
    setCheckingStatus(true);
    setStatusError("");
    try {
      const meResponse = await apiFetch(`${getApiUrl()}/api/v1/auth/me`);
      if (!meResponse.ok) return;
      const me = await meResponse.json() as MeResponse;
      if (!me.user) return;
      // The tour ends with the setup of this instance, which belongs to the owner. Other
      // accounts are not asked for it: opened from the guide, their tour only closes.
      if (!me.isAdmin) {
        setOnboardingCompleted(true);
        setConfigurationRequired(false);
        return;
      }

      const settingsResponse = await apiFetch(`${getApiUrl()}/api/v1/settings`);
      if (!settingsResponse.ok) throw new Error("Onboarding status could not be loaded.");
      const settingsPayload = await settingsResponse.json();
      const completed = Boolean(settingsPayload?.settings?.some(
        (setting: { key?: string; value?: string }) => (
          setting.key === "onboarding_completed" && setting.value === "true"
        ),
      ));
      setOnboardingCompleted(completed);
      if (completed) return;

      const bootstrapResponse = await apiFetch(`${getApiUrl()}/api/v1/bootstrap`);
      if (!bootstrapResponse.ok) throw new Error("AI configuration status could not be loaded.");
      const bootstrapPayload = await bootstrapResponse.json() as BootstrapResponse;
      const gate = bootstrapPayload.configurationGate;
      setConfigurationRequired(Boolean(gate?.required || !gate?.valid));
      if (!completed && openWhenIncomplete) {
        setStep(0);
        onOpenChange(true);
      }
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : "Onboarding status could not be loaded.");
      setConfigurationRequired(true);
      if (openWhenIncomplete) {
        setStep(0);
        onOpenChange(true);
      }
    } finally {
      setCheckingStatus(false);
    }
  }, [demo, onOpenChange]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const openTour = () => {
      setStep(0);
      onOpenChange(true);
      void loadStatus(false);
    };
    window.addEventListener("bb:open-tour", openTour);

    if (demo) {
      if (localStorage.getItem("bb_tour_seen") !== "1") {
        localStorage.setItem("bb_tour_seen", "1");
        openTour();
      }
    } else {
      void loadStatus(true);
    }

    return () => {
      window.removeEventListener("bb:open-tour", openTour);
    };
  }, [demo, loadStatus, onOpenChange]);

  async function finishTour() {
    if (checkingStatus) return;
    if (statusError) {
      await loadStatus(false);
      return;
    }
    if (demo || onboardingCompleted) {
      onOpenChange(false);
      return;
    }
    if (configurationRequired) {
      onOpenChange(false);
      window.dispatchEvent(new Event("bb:open-ai-setup"));
      return;
    }

    setCheckingStatus(true);
    try {
      const response = await apiFetch(`${getApiUrl()}/api/v1/settings/onboarding_completed`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "true" }),
      });
      if (!response.ok) throw new Error("Tour completion could not be saved.");
      setOnboardingCompleted(true);
      onOpenChange(false);
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : "Tour completion could not be saved.");
    } finally {
      setCheckingStatus(false);
    }
  }

  // Escape is the same as Skip: the tour is closed and remembered as seen.
  useDialog(open, windowRef, () => { if (!checkingStatus) void finishTour(); });

  if (!open) return null;
  const current = STEPS[step];
  const isLast = step === STEPS.length - 1;

  const next = () => (isLast ? void finishTour() : setStep((currentStep) => currentStep + 1));
  const back = () => setStep((currentStep) => Math.max(0, currentStep - 1));

  return (
    <div className="bb-overlay !z-[130]">
      <section
        ref={windowRef}
        tabIndex={-1}
        className="bb-dialog bb-dialog--md !max-w-xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        onKeyDown={(event) => {
          // The arrows move through the steps, as on a slide show.
          if (checkingStatus || (event.target as HTMLElement).closest("input, textarea")) return;
          if (event.key === "ArrowRight") { event.preventDefault(); next(); }
          if (event.key === "ArrowLeft") { event.preventDefault(); back(); }
        }}
      >
        <div className="bb-onboard__hero">
          <AgentSprite key={current.agent} agent={current.agent} state="working" className="bb-onboard__sprite" />
          <button type="button" className="bb-onboard__skip" onClick={() => void finishTour()} disabled={checkingStatus}>
            Skip
          </button>
        </div>
        <div className="bb-onboard__steps" aria-hidden="true">
          {STEPS.map((item, index) => <span key={item.eyebrow} data-done={index <= step || undefined} />)}
        </div>

        <div key={step} className="bb-dialog__body bb-rise !pt-5">
          {statusError && (
            <div className="mb-5 rounded-[var(--radius-control)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] px-3 py-2.5 text-sm text-[var(--color-danger)]" role="alert">
              <p>{statusError}</p>
              <button type="button" className="bb-action mt-3 h-8 px-3 text-xs" onClick={() => void loadStatus(false)} disabled={checkingStatus}>
                {checkingStatus ? "Checking…" : "Retry status check"}
              </button>
            </div>
          )}
          <p className="text-sm font-medium text-[var(--color-brand-text)]">{current.eyebrow}</p>
          <h2 id="onboarding-title" className="mt-1 text-[1.5rem] font-semibold leading-tight tracking-tight">{current.title}</h2>
          <p className="mt-3 text-[0.9375rem] leading-7 text-muted">{current.body}</p>
          <ul className="mt-5 space-y-2.5">
            {current.bullets.map((item) => (
              <li key={item} className="flex gap-3 text-sm leading-6">
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]" aria-hidden="true">
                  <Check className="size-3" strokeWidth={3} />
                </span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        <footer className="bb-dialog__foot !justify-between">
          <span className="text-sm tabular-nums text-muted">Step {step + 1} of {STEPS.length}</span>
          <div className="flex gap-2">
            {step > 0 && (
              <button type="button" disabled={checkingStatus} className="bb-action h-10 px-4 text-sm" onClick={back}>
                Back
              </button>
            )}
            <button type="button" className="bb-action bb-action--primary h-10 px-5 text-sm font-semibold" disabled={checkingStatus} onClick={next}>
              {checkingStatus
                ? "Checking…"
                : isLast
                  ? onboardingCompleted || demo
                    ? "Finish"
                    : configurationRequired
                      ? "Set up AI"
                      : "Finish"
                  : "Continue"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
