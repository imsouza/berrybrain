"use client";

import dynamic from "next/dynamic";
import localFont from "next/font/local";
import { useRef } from "react";
import { ChevronDown } from "lucide-react";
import { APP_VERSION, PublicShell } from "@/components/public-site/public-pages";
import { OpeningTitle } from "./opening-title";
import { goTo } from "./scenes";
import { StoryActions } from "./story-actions";
import "./landing.css";

const StoryScenery = dynamic(() => import("./story").then((module) => module.StoryScenery));
const StoryScreens = dynamic(() => import("./story").then((module) => module.StoryScreens));

/*
 * The typeface of the brand: without it, each computer shows the big titles in another one.
 * Its name comes from this constant. "inter" would also replace the font of the navbar.
 */
const landingFont = localFont({ src: "./fonts/inter-latin.woff2", weight: "100 900", variable: "--font-landing", display: "swap" });

export function LandingPage() {
  const track = useRef<HTMLDivElement>(null);
  return (
    <PublicShell berry={false}>
      <div className={`bb-landing ${landingFont.variable}`}>
        <StoryScenery track={track} />
        <div ref={track} className="bb-story">
          <section id="welcome" className="bb-scene bb-scene--welcome">
            <div className="bb-scene-words">
              <OpeningTitle text="Your notes, connected." />
              <p className="bb-scene-text">BerryBrain reads your notes, links the ideas and answers with sources.</p>
              <StoryActions tone="theme" />
            </div>
            <div className="bb-scene-hint">
              <span>v{APP_VERSION} · Self-hosted</span>
              <a href="#write" aria-label="Go to the next section" onClick={(event) => { event.preventDefault(); goTo(1); }}>
                <ChevronDown aria-hidden="true" />
              </a>
            </div>
          </section>
          <StoryScreens />
        </div>
      </div>
    </PublicShell>
  );
}
