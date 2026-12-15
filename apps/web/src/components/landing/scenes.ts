/** The screens of the landing page, in the order of the story. */
export const SCENES = [
  { id: "welcome", label: "Welcome" },
  { id: "write", label: "Write" },
  { id: "connect", label: "Connect" },
  { id: "ask", label: "Ask" },
  { id: "agents", label: "Agents" },
  { id: "yours", label: "Your data" },
  { id: "start", label: "Start" },
] as const;

/** Time on each screen while the page moves by itself. */
export const SCENE_SECONDS = 9;

export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

export function goTo(index: number) {
  const behavior = window.matchMedia(REDUCED_MOTION).matches ? "auto" : "smooth";
  document.getElementById(SCENES[index].id)?.scrollIntoView({ behavior, block: "start" });
}
