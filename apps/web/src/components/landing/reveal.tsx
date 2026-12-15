"use client";

import type { ReactNode } from "react";
import { m } from "motion/react";
import { eachWord } from "./opening-title";

const EASE = [0.22, 1, 0.36, 1] as const;
const VIEW = { once: true, amount: 0.35 } as const;

/** The words of a title come up, one after the other. */
export function RisingTitle({ text }: { text: string }) {
  return (
    <m.h2
      className="bb-scene-title"
      initial="hidden"
      whileInView="shown"
      viewport={VIEW}
      transition={{ staggerChildren: 0.07 }}
    >
      {eachWord(text, (word) => (
        <m.span variants={{ hidden: { y: "115%" }, shown: { y: "0%", transition: { duration: 0.8, ease: EASE } } }}>{word}</m.span>
      ))}
    </m.h2>
  );
}

export function Reveal({
  children, className, delay = 0, from = 36,
}: { children: ReactNode; className?: string; delay?: number; from?: number }) {
  return (
    <m.div
      className={className}
      initial={{ opacity: 0, y: from }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={VIEW}
      transition={{ duration: 0.8, delay, ease: EASE }}
    >
      {children}
    </m.div>
  );
}
