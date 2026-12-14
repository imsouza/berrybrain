"use client";

import type { RefObject } from "react";
import { m, useScroll, useSpring, useTransform } from "motion/react";
import { BERRY_NODES, BERRY_PARTS, BERRY_SIZE } from "./berry-shape";

const CENTER = { x: BERRY_SIZE.width / 2, y: BERRY_SIZE.height / 2 };

/*
 * One berry for the whole page. It starts in full colour beside the title; then it
 * stays behind each screen as a translucent mark, always at another place.
 */
const PLACES = {
  wide: {
    x: ["0vw", "-52vw", "-20vw", "6vw", "-22vw", "-50vw", "-22vw"],
    y: ["0vh", "12vh", "6vh", "-8vh", "18vh", "-6vh", "0vh"],
    scale: [1, 1.35, 1.7, 1.45, 1.6, 1.4, 1.2],
    rotate: [0, -14, 0, 12, 0, -10, 0],
  },
  narrow: {
    x: ["0vw", "-30vw", "20vw", "-24vw", "0vw", "28vw", "0vw"],
    y: ["0vh", "28vh", "24vh", "20vh", "34vh", "26vh", "20vh"],
    scale: [1, 1.5, 1.6, 1.5, 1.7, 1.5, 1.3],
    rotate: [0, -14, 10, -8, 0, 10, 0],
  },
};
const OPACITY = [1, 0.1, 0.07, 0.1, 0.07, 0.1, 0];

export function TravellingBerry({
  track, wide, still,
}: { track: RefObject<HTMLElement | null>; wide: boolean; still: boolean }) {
  const { scrollYProgress } = useScroll({ target: track, offset: ["start start", "end end"] });
  // It follows the page with a little delay, like something with weight.
  const followed = useSpring(scrollYProgress, { stiffness: 70, damping: 22, mass: 0.6 });
  const progress = still ? scrollYProgress : followed;
  const stops = OPACITY.map((_, index) => index / (OPACITY.length - 1));
  const places = wide ? PLACES.wide : PLACES.narrow;
  const x = useTransform(progress, stops, places.x);
  const y = useTransform(progress, stops, places.y);
  const scale = useTransform(progress, stops, places.scale);
  const rotate = useTransform(progress, stops, places.rotate);
  const opacity = useTransform(progress, [0, stops[1] * 0.75, ...stops.slice(1)], [1, 0.1, ...OPACITY.slice(1)]);
  const lights = useTransform(progress, [0, stops[1] * 0.5], [1, 0]);

  return (
    <div className="bb-berry-layer" aria-hidden="true">
      <m.div className="bb-berry" style={still ? { opacity } : { x, y, scale, rotate, opacity }}>
        <svg viewBox={`0 0 ${BERRY_SIZE.width} ${BERRY_SIZE.height}`}>
          {/* The parts come from outside and join, like the notes do. */}
          {BERRY_PARTS.map((part, index) => (
            <m.path
              key={part.d}
              d={part.d}
              className={`bb-berry-part bb-berry-part--${part.kind}`}
              initial={{ opacity: 0, x: (part.x - CENTER.x) * 1.1, y: (part.y - CENTER.y) * 1.1, scale: 0.7 }}
              animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
              transition={{ type: "spring", stiffness: 90, damping: 14, delay: 0.1 + (BERRY_PARTS.length - index) * 0.07 }}
            />
          ))}
        </svg>
        {/* The signal runs only when the berry is complete. Outside the drawing, it moves without painting the berry again. */}
        <m.div style={{ opacity: lights }}>
          {BERRY_NODES.map(([x, y], index) => (
            <span
              key={`${x}-${y}`}
              className="bb-berry-light"
              style={{
                left: `${(x / BERRY_SIZE.width) * 100}%`,
                top: `${(y / BERRY_SIZE.height) * 100}%`,
                animationDelay: `${1.4 + index * 0.45}s`,
              }}
            />
          ))}
        </m.div>
      </m.div>
    </div>
  );
}
