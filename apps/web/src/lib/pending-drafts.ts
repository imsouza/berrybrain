// Memory only. Survives SPA remounts without writing note text to browser storage.
// Scope includes the authenticated session's CSRF token; never reuse across logins.
export type PendingDraft = { text: string; baseContent: string; baseHash: string };
const pending = new Map<string, PendingDraft>();

export function draftKey(api: string, sessionScope: string, path: string): string | null {
  return sessionScope ? JSON.stringify([api, sessionScope, path]) : null;
}
export function keepDraft(key: string | null, draft: PendingDraft) {
  if (!key) return;
  if (draft.text === draft.baseContent) pending.delete(key);
  else pending.set(key, draft);
}
export function readDraft(key: string | null): PendingDraft | undefined {
  return key ? pending.get(key) : undefined;
}
export function forgetDraft(key: string | null) {
  if (key) pending.delete(key);
}
export function acknowledgeDraft(key: string | null, savedText: string, savedHash: string) {
  if (!key) return;
  const current = pending.get(key);
  if (!current) return;
  if (current.text === savedText) pending.delete(key);
  else pending.set(key, { ...current, baseContent: savedText, baseHash: savedHash });
}

/** Carry the title heading the server changed on rename into the open draft. */
export function adoptRenamedHeading(before: string, after: string, draft: string): string {
  if (draft === before) return after;
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  const changed = oldLines.findIndex((line, index) => line !== newLines[index]);
  if (changed < 0) return draft;
  const draftLines = draft.split("\n");
  const position = draftLines.indexOf(oldLines[changed]);
  if (position < 0) return draft;
  draftLines[position] = newLines[changed];
  return draftLines.join("\n");
}
