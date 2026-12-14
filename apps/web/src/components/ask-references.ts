import { appPath } from "@/contexts/workspace-context";

export type AskReference = {
  kind: "note" | "graph_node" | "attachment" | "vault";
  id: number | string;
  stableId: string;
  title: string;
  path?: string;
  nodeType?: string;
  noteTitle?: string;
  vaultId?: string;
  vaultName?: string;
  vaultPath?: string;
  current: boolean;
  evidenceIds: string[];
  sourceNotes?: Array<{ id: number; title: string; path: string; vaultId?: string; vaultName?: string; vaultPath?: string }>;
};

export function askNoteHref(path: string): string {
  return appPath(`/brain?note=${encodeURIComponent(path)}`);
}

export function askVaultHref(path: string): string {
  return appPath(`/brain?vault=${encodeURIComponent(path)}`);
}

export function askReferenceHref(reference: AskReference): string | null {
  if (reference.kind === "note" && reference.path) {
    return askNoteHref(reference.path);
  }
  if (reference.kind === "attachment" && reference.path) {
    return askNoteHref(reference.path);
  }
  if (reference.kind === "vault") {
    const vaultPath = reference.vaultPath || reference.path;
    return vaultPath ? askVaultHref(vaultPath) : null;
  }
  if (reference.kind === "graph_node") {
    const id = typeof reference.id === "number" ? reference.id : Number(reference.id);
    if (Number.isSafeInteger(id) && id > 0) {
      return appPath(`/graph/nodes/${id}`);
    }
  }
  return null;
}

export function verifiedReference(marker: string, references: AskReference[]): AskReference | undefined {
  const resolvedVault = /^resolved:vault:([A-Za-z0-9][A-Za-z0-9._-]{0,35})$/.exec(marker);
  if (resolvedVault) {
    return references.find((item) => item.kind === "vault" && String(item.id) === resolvedVault[1]);
  }
  const resolved = /^resolved:(note|graph_node|attachment):([1-9]\d*)$/.exec(marker);
  if (resolved) {
    const id = Number(resolved[2]);
    return Number.isSafeInteger(id)
      ? references.find((item) => item.kind === resolved[1] && Number(item.id) === id)
      : undefined;
  }
  return references.find((item) => item.evidenceIds.includes(marker));
}

export function formatAskReferenceLabel(reference: AskReference, references: AskReference[] = []): string {
  const title = (reference.title || "Reference").trim().replace(/\s+/g, " ");
  const sameTitle = references.filter(
    (item) => (item.title || "Reference").trim().replace(/\s+/g, " ").toLocaleLowerCase() === title.toLocaleLowerCase(),
  );
  if (sameTitle.length <= 1) return title;
  const kindLabel = reference.kind === "note"
    ? "note"
    : reference.kind === "attachment"
      ? "attachment"
      : reference.kind === "vault"
        ? "vault"
        : `graph ${reference.nodeType || "node"}`;
  const qualifiers = [kindLabel];
  if (reference.vaultName && reference.kind !== "vault") {
    qualifiers.push(reference.vaultName);
  }
  if (reference.path && (reference.kind === "note" || reference.kind === "attachment")) {
    const slash = reference.path.lastIndexOf("/");
    const folder = slash > 0 ? reference.path.slice(0, slash) : "";
    if (folder && folder !== reference.vaultName) {
      qualifiers.push(folder);
    }
  }
  return `${title} (${qualifiers.join(" · ")})`;
}
