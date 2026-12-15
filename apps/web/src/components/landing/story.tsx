"use client";

/*
 * Everything that needs the animation library. The landing page loads this file apart,
 * so that its first screen can be read and used before.
 */

import { Suspense, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { LazyMotion, MotionConfig, MotionGlobalConfig, domAnimation } from "motion/react";
import { Reveal, RisingTitle } from "./reveal";
import { REDUCED_MOTION, SCENES, goTo } from "./scenes";
import { AgentParade, AskedQuestion, GrowingGraph, StartCommands, WhereItRuns, WritingNote } from "./scene-visuals";
import { StoryActions } from "./story-actions";
import { Timeline } from "./timeline";
import { TravellingBerry } from "./travelling-berry";

// Before the first render in the browser: the opening animation starts with it.
if (typeof window !== "undefined") MotionGlobalConfig.skipAnimations = window.matchMedia(REDUCED_MOTION).matches;

/** On the server there is no window: there, the answer is `fallback`. */
function useMedia(query: string, fallback: boolean) {
  return useSyncExternalStore(
    useCallback((changed) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    }, [query]),
    () => window.matchMedia(query).matches,
    () => fallback,
  );
}

/** The position in the story changes often. It is here so that the screens do not render again with it. */
function StoryTimeline({ track, wide, still }: { track: RefObject<HTMLElement | null>; wide: boolean; still: boolean }) {
  const [active, setActive] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [finished, setFinished] = useState(false);

  // The screen that crosses the middle of the window is the current one.
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) setActive(SCENES.findIndex((scene) => scene.id === entry.target.id));
      }
    }, { rootMargin: "-50% 0px -50% 0px" });
    // The footer is not part of the story.
    const end = new IntersectionObserver(([entry]) => {
      setFinished(entry.intersectionRatio < 0.8 && entry.boundingClientRect.bottom < window.innerHeight);
    }, { threshold: [0, 0.8] });
    const root = track.current;
    if (!root) return;
    let watched = 0;
    const watch = () => {
      const screens = [...root.querySelectorAll(".bb-scene")];
      if (screens.length === watched) return;
      watched = screens.length;
      observer.disconnect();
      end.disconnect();
      for (const screen of screens) observer.observe(screen);
      if (screens.length) end.observe(screens[screens.length - 1]);
    };
    watch();
    // The later screens come in their own file and can arrive after this runs. They are
    // children of the track: the animations inside the screens need not be watched.
    const arrivals = new MutationObserver(watch);
    arrivals.observe(root, { childList: true });
    return () => {
      arrivals.disconnect();
      observer.disconnect();
      end.disconnect();
    };
  }, [track]);

  // The page moves by itself only for somebody who just arrived and lets it move.
  useEffect(() => {
    if (still || window.scrollY > 8 || window.location.hash) return;
    const start = setTimeout(() => setPlaying(true), 600);
    return () => clearTimeout(start);
  }, [still]);

  useEffect(() => {
    const stop = (event: Event) => {
      if (event.target instanceof Element && event.target.closest("[data-bb-autoplay]")) return;
      setPlaying(false);
    };
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const name of events) window.addEventListener(name, stop, { passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, stop);
    };
  }, []);

  const last = active === SCENES.length - 1;
  const moving = playing && !last;
  return (
    <Timeline
      active={active}
      wide={wide}
      playing={moving}
      hidden={finished}
      onGo={(index) => {
        setPlaying(false);
        goTo(index);
      }}
      onNext={() => {
        if (!last) goTo(active + 1);
      }}
      onToggle={() => {
        if (last) goTo(0);
        setPlaying(!moving);
      }}
    />
  );
}

function Motion({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
}

/** What stays in the window while the screens pass: the berry and the timeline. */
export function StoryScenery({ track }: { track: RefObject<HTMLElement | null> }) {
  const wide = useMedia("(min-width: 1024px)", true);
  const still = useMedia(REDUCED_MOTION, false);

  useEffect(() => {
    MotionGlobalConfig.skipAnimations = still;
  }, [still]);

  return (
    <Motion>
      <TravellingBerry track={track} wide={wide} still={still} />
      <StoryTimeline track={track} wide={wide} still={still} />
    </Motion>
  );
}

/** The screens after the first one. With Suspense, the browser starts them one at a time. */
export function StoryScreens() {
  const still = useMedia(REDUCED_MOTION, false);
  return (
    <Motion>
      <section id="write" className="bb-scene bb-scene--split">
        <Suspense>
          <div className="bb-scene-words">
            <RisingTitle text="Write plain notes." />
            <Reveal delay={0.25}><p className="bb-scene-text">They are Markdown files in a folder on your disk. Any editor opens them.</p></Reveal>
          </div>
          <WritingNote still={still} />
        </Suspense>
      </section>

      <section id="connect" className="bb-scene bb-scene--split bb-scene--turned">
        <Suspense>
          <div className="bb-scene-words">
            <RisingTitle text="See the links." />
            <Reveal delay={0.25}>
              <p className="bb-scene-text">BerryBrain finds the ideas in your notes and joins them. Each link keeps its evidence.</p>
              <p className="bb-scene-legend"><span data-kind="note">Note</span><span data-kind="idea">Idea</span></p>
            </Reveal>
          </div>
          <GrowingGraph still={still} />
        </Suspense>
      </section>

      <section id="ask" className="bb-scene bb-scene--split">
        <Suspense>
          <div className="bb-scene-words">
            <RisingTitle text={"Ask.\nGet the source."} />
            <Reveal delay={0.25}><p className="bb-scene-text">Each answer names the notes that it used. Without a source, there is no answer.</p></Reveal>
          </div>
          <AskedQuestion />
        </Suspense>
      </section>

      <section id="agents" className="bb-scene bb-scene--stage">
        <Suspense>
          <div className="bb-scene-words">
            <RisingTitle text="Eight agents do the rest." />
            <Reveal delay={0.25}><p className="bb-scene-text">Watch them work, live, on your home screen.</p></Reveal>
          </div>
          <AgentParade still={still} />
        </Suspense>
      </section>

      <section id="yours" className="bb-scene bb-scene--split bb-scene--turned">
        <Suspense>
          <div className="bb-scene-words">
            <RisingTitle text="Your notes stay yours." />
            <Reveal delay={0.25}><p className="bb-scene-text">You decide where the AI runs. Change it when you want.</p></Reveal>
          </div>
          <Reveal className="min-w-0" delay={0.2} from={70}><WhereItRuns /></Reveal>
        </Suspense>
      </section>

      <section id="start" className="bb-scene bb-scene--start">
        <Suspense>
          <div className="bb-start-berry" aria-hidden="true" />
          <div className="bb-scene-words">
            <RisingTitle text={"Three commands.\nDone."} />
            <Reveal delay={0.25}><p className="bb-scene-text">Then open localhost:3000 and write your first note.</p></Reveal>
          </div>
          <StartCommands />
          <StoryActions tone="light" />
        </Suspense>
      </section>
    </Motion>
  );
}
