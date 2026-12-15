"use client";

import { AgentSprite } from "@/components/agents/agent-sprite";
import { PublicShell } from "@/components/public-site/public-pages";
import { appPath } from "@/contexts/workspace-context";

/** An address that leads nowhere: say so plainly and offer the two ways back. */
export default function NotFound() {
  return (
    <PublicShell>
      <section className="bb-rise mx-auto flex w-full max-w-xl flex-col items-center px-6 py-16 text-center md:py-24">
        <AgentSprite agent="researcher" state="working" className="!h-[120px] !w-[204px]" />
        <p className="mt-6 text-sm font-medium text-[var(--color-brand-text)]">Error 404</p>
        <h1 className="mt-2 text-[2rem] font-semibold leading-tight tracking-tight">This page is not here.</h1>
        <p className="mt-3 max-w-md text-[0.9375rem] leading-7 text-muted">
          The researcher looked everywhere. The link may be old, or the page has moved.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <a href={appPath("/brain")} className="bb-action bb-action--primary h-11 px-5 text-sm font-semibold">
            Go to my notes
          </a>
          <a href={appPath("/")} className="bb-action h-11 px-5 text-sm">
            Back to the start
          </a>
        </div>
      </section>
    </PublicShell>
  );
}
