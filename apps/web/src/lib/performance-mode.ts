"use client";

import { useSyncExternalStore } from "react";
import { CHOICE_KEY, SLOW_KEY } from "@/lib/performance-boot";

/*
 * Performance mode: for a computer that cannot draw the interface fast enough.
 * The choice belongs to the device, not to the account: the same owner can have a
 * fast laptop and a small home server. The page has data-performance="light" when the
 * mode is active; the styles then remove movement, blur and large drawings.
 */

export type PerformanceChoice = "auto" | "on" | "off";

const CHANGED = "bb:performance-changed";

export function readPerformanceChoice(): PerformanceChoice {
  try {
    const value = localStorage.getItem(CHOICE_KEY);
    return value === "on" || value === "off" ? value : "auto";
  } catch {
    return "auto";
  }
}

export function deviceIsSlow(): boolean {
  try {
    return localStorage.getItem(SLOW_KEY) === "1";
  } catch {
    return false;
  }
}

function apply() {
  const choice = readPerformanceChoice();
  const light = choice === "on" || (choice === "auto" && deviceIsSlow());
  if (light) document.documentElement.dataset.performance = "light";
  else delete document.documentElement.dataset.performance;
  window.dispatchEvent(new Event(CHANGED));
}

export function setPerformanceChoice(choice: PerformanceChoice) {
  try {
    localStorage.setItem(CHOICE_KEY, choice);
    // A new automatic choice measures the device again.
    if (choice === "auto") localStorage.removeItem(SLOW_KEY);
  } catch { /* The page still changes; only the next visit forgets it. */ }
  apply();
  if (choice === "auto") void measureDevice();
}

export function lightModeActive(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.performance === "light";
}

/** No movement at all: performance mode, or the setting of the operating system. */
export function movementIsOff(): boolean {
  return lightModeActive() || (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function subscribe(changed: () => void) {
  const media = window.matchMedia("(prefers-reduced-motion: reduce)");
  window.addEventListener(CHANGED, changed);
  media.addEventListener("change", changed);
  return () => {
    window.removeEventListener(CHANGED, changed);
    media.removeEventListener("change", changed);
  };
}

export const useLightMode = () => useSyncExternalStore(subscribe, lightModeActive, () => false);
export const usePerformanceChoice = () => useSyncExternalStore<PerformanceChoice>(subscribe, readPerformanceChoice, () => "auto");

const FRAMES = 60;
const SLOW_FRAME_MS = 34;

/** The median time between pictures, in milliseconds, or null when the page was hidden meanwhile. */
function medianFrame(): Promise<number | null> {
  return new Promise((resolve) => {
    const times: number[] = [];
    let before = 0;
    const next = (now: number) => {
      if (document.hidden) return resolve(null);
      if (before) times.push(now - before);
      before = now;
      if (times.length < FRAMES) requestAnimationFrame(next);
      else resolve(times.sort((a, b) => a - b)[FRAMES >> 1]);
    };
    requestAnimationFrame(next);
  });
}

let measuring = false;

/**
 * Automatic choice: a device that stays below 30 pictures each second gets the light
 * interface. It is measured twice, because one slow moment is not a slow device.
 */
export async function measureDevice(): Promise<void> {
  if (measuring || readPerformanceChoice() !== "auto" || deviceIsSlow() || movementIsOff()) return;
  measuring = true;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      const frame = await medianFrame();
      if (frame === null || frame < SLOW_FRAME_MS) return;
    }
    if (readPerformanceChoice() !== "auto") return;
    localStorage.setItem(SLOW_KEY, "1");
    apply();
  } catch { /* Without storage, the interface keeps its movement. */ } finally {
    measuring = false;
  }
}
