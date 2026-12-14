"use client";

import { m } from "motion/react";
import { Pause, Play } from "lucide-react";
import { SCENES, SCENE_SECONDS } from "./scenes";

const RING = 2 * Math.PI * 14;

/** Where the reader is in the story. The ring is the time left on this screen. */
export function Timeline({
  active, wide, playing, hidden, onGo, onNext, onToggle,
}: {
  active: number;
  wide: boolean;
  playing: boolean;
  hidden: boolean;
  onGo: (index: number) => void;
  onNext: () => void;
  onToggle: () => void;
}) {
  const last = SCENES.length - 1;
  return (
    <nav
      aria-label="Page sections"
      className="bb-rail"
      data-tone={active === last ? "light" : "theme"}
      data-hidden={hidden || undefined}
    >
      <ol>
        <li aria-hidden="true" className="bb-rail-line">
          <m.span
            key={wide ? "down" : "across"}
            style={wide ? { originY: 0 } : { originX: 0 }}
            initial={false}
            animate={wide ? { scaleY: active / last } : { scaleX: active / last }}
            transition={{ type: "spring", stiffness: 120, damping: 24 }}
          />
        </li>
        {SCENES.map((scene, index) => (
          <li key={scene.id}>
            <a
              href={`#${scene.id}`}
              className="bb-rail-stop"
              data-passed={index <= active || undefined}
              aria-current={index === active ? "step" : undefined}
              onClick={(event) => {
                event.preventDefault();
                onGo(index);
              }}
            >
              <span className="bb-rail-label">{scene.label}</span>
              <span className="bb-rail-dot" />
              {index === active && playing && (
                <svg viewBox="0 0 32 32" aria-hidden="true">
                  <m.circle
                    cx="16"
                    cy="16"
                    r="14"
                    strokeDasharray={RING}
                    initial={{ strokeDashoffset: RING }}
                    animate={{ strokeDashoffset: 0 }}
                    transition={{ duration: SCENE_SECONDS, ease: "linear" }}
                    onAnimationComplete={onNext}
                  />
                </svg>
              )}
            </a>
          </li>
        ))}
      </ol>
      <button
        type="button"
        className="bb-rail-play"
        data-bb-autoplay
        onClick={onToggle}
        aria-label={playing ? "Pause automatic scroll" : "Start automatic scroll"}
        title={playing ? "Pause automatic scroll" : "Start automatic scroll"}
      >
        {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
      </button>
    </nav>
  );
}
