"use client";

import { useEffect, useRef, useState } from "react";
import { movementIsOff } from "@/lib/performance-mode";

const DURATION_MS = 700;

/** A number that counts up once when it appears, as on the landing page. */
export function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(value);
  const first = useRef(true);
  useEffect(() => {
    if (!first.current || movementIsOff() || value < 10) return;
    first.current = false;
    let frame = 0;
    const start = performance.now();
    const step = (time: number) => {
      const progress = Math.min(1, (time - start) / DURATION_MS);
      setShown(Math.round(value * (1 - (1 - progress) ** 3)));
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value]);
  useEffect(() => { if (!first.current) setShown(value); }, [value]);
  return (
    <>
      <span aria-hidden="true">{shown.toLocaleString()}</span>
      <span className="sr-only">{value.toLocaleString()}</span>
    </>
  );
}
