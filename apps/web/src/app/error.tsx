"use client";

import { useEffect } from "react";
import { RotateCcw } from "lucide-react";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { PublicShell } from "@/components/public-site/public-pages";
import { appPath } from "@/contexts/workspace-context";

/** A screen that failed while drawing: offer to draw it again, with the reference the server logged. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <PublicShell>
      <section className="bb-rise mx-auto flex w-full max-w-xl flex-col items-center px-6 py-16 text-center md:py-24" role="alert">
        <AgentSprite agent="judge" state="waiting" className="!h-[120px] !w-[204px]" />
        <p className="mt-6 text-sm font-medium text-[var(--color-brand-text)]">Something went wrong</p>
        <h1 className="mt-2 text-[2rem] font-semibold leading-tight tracking-tight">This screen could not be shown.</h1>
        <p className="mt-3 max-w-md text-[0.9375rem] leading-7 text-muted">
          Trying again usually works. If it keeps happening, the browser console has the details.
        </p>
        {error.digest && <p className="mt-2 font-mono text-xs text-muted-soft">Reference {error.digest}</p>}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button type="button" onClick={reset} className="bb-action bb-action--primary h-11 gap-2 px-5 text-sm font-semibold">
            <RotateCcw className="size-4" aria-hidden="true" />
            Try again
          </button>
          <a href={appPath("/")} className="bb-action h-11 px-5 text-sm">
            Back to the start
          </a>
        </div>
      </section>
    </PublicShell>
  );
}
