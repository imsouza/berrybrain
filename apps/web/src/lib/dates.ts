/*
 * The server keeps times in UTC, and some answers write them without a time zone
 * ("2026-12-14T23:39:11"). The browser reads such a text as local time, which moves
 * every entry by the difference to UTC. Every time from the server goes through here.
 */
const WITHOUT_ZONE = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

export function serverTime(value: string | number | null | undefined): number {
  if (value === null || value === undefined || value === "") return Number.NaN;
  if (typeof value === "number") return value;
  return Date.parse(WITHOUT_ZONE.test(value) ? `${value}Z` : value);
}

export function serverDate(value: string | number | null | undefined): Date | null {
  const time = serverTime(value);
  return Number.isFinite(time) ? new Date(time) : null;
}

const minute = 60_000;

/** "now", "5 min ago", "3 h ago", "yesterday", then the date. */
export function timeAgo(value: string | number | null | undefined, now = Date.now()): string {
  const time = serverTime(value);
  if (!Number.isFinite(time)) return "";
  const passed = Math.max(0, now - time);
  if (passed < minute) return "now";
  if (passed < 60 * minute) return `${Math.floor(passed / minute)} min ago`;
  if (passed < 24 * 60 * minute) return `${Math.floor(passed / (60 * minute))} h ago`;
  if (passed < 48 * 60 * minute) return "yesterday";
  return new Date(time).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function clockTime(value: string | number | null | undefined, seconds = false): string {
  const date = serverDate(value);
  return date ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) }) : "";
}
