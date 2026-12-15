"use client";

import { ArrowRight, BookOpen } from "lucide-react";
import { usePublicAccess } from "@/components/public-site/public-pages";
import { appPath } from "@/contexts/workspace-context";

/** Opens the system, or its setup when there is no owner yet. */
export function StoryActions({ tone }: { tone: "theme" | "light" }) {
  const { state } = usePublicAccess();
  const setup = state === "setup";
  return (
    <div className="bb-scene-actions">
      <a href={appPath(setup ? "/setup" : "/brain")} className={`bb-action ${tone === "theme" ? "bb-action--primary" : ""}`}>
        {setup ? "Set up BerryBrain" : "Open BerryBrain"}<ArrowRight aria-hidden="true" />
      </a>
      <a href={appPath("/docs")} className={`bb-action ${tone === "light" ? "bb-action--ghost" : ""}`}><BookOpen aria-hidden="true" />Documentation</a>
    </div>
  );
}
