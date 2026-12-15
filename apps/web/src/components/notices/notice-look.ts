import { AlertCircle, Bell, Info, Lightbulb, Network, type LucideIcon } from "lucide-react";

/** How a notification shows its kind: a short name, an icon and a colour. */
export function noticeLook(type: string): { label: string; Icon: LucideIcon; tone: string } {
  if (/fail|error|offline/.test(type)) return { label: "Needs attention", Icon: AlertCircle, tone: "var(--color-danger)" };
  if (/insight/.test(type)) return { label: "Insight", Icon: Lightbulb, tone: "var(--color-accent)" };
  if (/graph|connection/.test(type)) return { label: "Graph", Icon: Network, tone: "var(--chart-cloud)" };
  if (/backup|system|update/.test(type)) return { label: "System", Icon: Info, tone: "var(--color-muted)" };
  return { label: type ? type.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase()) : "Notice", Icon: Bell, tone: "var(--color-muted)" };
}
