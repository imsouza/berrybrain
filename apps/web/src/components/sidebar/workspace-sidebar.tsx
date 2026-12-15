"use client";

import { serverTime } from "@/lib/dates";
import type { Route } from "next";
import { useCallback, useEffect, useMemo, useState, type DragEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { pollResource } from "@/lib/poll-resource";
import berryMark from "../../../public/berry-mark.svg";
import packageMetadata from "../../../package.json";
import { useWorkspace, appPath, apiFetch } from "@/contexts/workspace-context";
import { AccountMenu } from "@/components/sidebar/account-menu";
import { t } from "@/i18n";
import { askConfirmation, askText } from "@/components/ui/ask-user";
import { workerHeartbeatStale } from "@/lib/diagnostics";
import { Home, MessageSquare, Network, Activity, Settings, Plus, ArrowUpDown, ArrowDown, ArrowUp, Bell, CircleHelp, FolderPlus } from "lucide-react";
import { AgentSprite } from "@/components/agents/agent-sprite";
import { AgentDock } from "@/components/agents/agent-dock";
import { useAgents } from "@/components/agents/agents-store";
import { jobLabel } from "@/lib/job-labels";

const appVersion = process.env.NEXT_PUBLIC_BERRYBRAIN_VERSION || packageMetadata.version;

type VaultSortMode = "recent_desc" | "recent_asc" | "content_desc" | "alpha_asc" | "alpha_desc" | "manual";

const VAULT_SORT_CYCLE: VaultSortMode[] = [
  "recent_desc",
  "recent_asc",
  "content_desc",
  "alpha_asc",
  "alpha_desc",
];

const VAULT_SORT_LABELS: Record<VaultSortMode, string> = {
  recent_desc: "Most recent first (↓)",
  recent_asc: "Oldest first (↑)",
  content_desc: "By content & volume (↓)",
  alpha_asc: "Alphabetical A–Z (↑)",
  alpha_desc: "Alphabetical Z–A (↓)",
  manual: "Manual order",
};

type FolderInfo = {
  name: string;
  path: string;
  parent_path?: string;
  depth?: number;
  note_count?: number;
  total_note_count?: number;
  total_size_bytes?: number;
  updated_at?: string | null;
  has_subfolders?: boolean;
  protected?: boolean;
  kind?: "vault" | "folder";
};
function encodeFolder(path: string) { return path.split("/").map(encodeURIComponent).join("/"); }
function encodeVaultPath(path: string) { return path.split("/").map(encodeURIComponent).join("/"); }

type WorkspaceSidebarProps = {
  mobileOpen?: boolean;
  onMobileClose?: () => void;
};

export function WorkspaceSidebar({ mobileOpen = false, onMobileClose }: WorkspaceSidebarProps = {}) {
  const w = useWorkspace();
  const router = useRouter();
  const notes = w.notes;
  const pathname = usePathname();
  const isDemo = pathname === "/demo" || pathname.endsWith("/demo");
  const [attentionCount, setAttentionCount] = useState(0);
  const agents = useAgents(isDemo ? "__demo__" : w.api);
  const busyNotes = useMemo(() => {
    const map = new Map<string, { agent: string; name: string; type: string }>();
    for (const agent of agents.snapshot?.agents ?? []) {
      for (const job of agent.jobs) if (job.notePath && !map.has(job.notePath)) map.set(job.notePath, { agent: agent.id, name: agent.name, type: job.type });
    }
    return map;
  }, [agents.snapshot]);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const [folders, setFolders] = useState<FolderInfo[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [folderOrder, setFolderOrder] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      return JSON.parse(localStorage.getItem("bb_vault_folder_order") || "[]");
    } catch {
      return [];
    }
  });
  const [noteOrder, setNoteOrder] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      return JSON.parse(localStorage.getItem("bb_vault_note_order") || "[]");
    } catch {
      return [];
    }
  });
  const [dragOverFolder, setDragOverFolder] = useState("");
  const [dragOverNote, setDragOverNote] = useState("");
  const [vaultSort, setVaultSort] = useState<VaultSortMode>(() => {
    if (typeof window === "undefined") return "recent_desc";
    try {
      const saved = localStorage.getItem("bb_vault_sort") as VaultSortMode | null;
      if (saved && (VAULT_SORT_CYCLE.includes(saved) || saved === "manual")) {
        return saved;
      }
      const hasCustomOrder =
        JSON.parse(localStorage.getItem("bb_vault_folder_order") || "[]").length > 0 ||
        JSON.parse(localStorage.getItem("bb_vault_note_order") || "[]").length > 0;
      return hasCustomOrder ? "manual" : "recent_desc";
    } catch {
      return "recent_desc";
    }
  });

  function cycleVaultSort() {
    setVaultSort((current) => {
      const idx = VAULT_SORT_CYCLE.indexOf(current);
      const next = VAULT_SORT_CYCLE[(idx + 1) % VAULT_SORT_CYCLE.length];
      try {
        localStorage.setItem("bb_vault_sort", next);
      } catch {}
      return next;
    });
  }

  useEffect(() => {
    const refresh = () => setNotificationRevision(value => value + 1);
    window.addEventListener("bb:notifications-changed", refresh);
    return () => window.removeEventListener("bb:notifications-changed", refresh);
  }, []);

  useEffect(() => {
    if (w.demo) {
      setAttentionCount(0);
      return;
    }
    return pollResource<{ unreadCount?: number }>(
      `${w.api}/api/v1/notifications/summary`,
      payload => {
          setAttentionCount(Math.max(0, payload.unreadCount || 0));
      },
      30_000,
    );
  }, [w.api, notificationRevision, w.demo]);

  const loadFolders = useCallback(async () => {
    if (w.demo) {
      setFolders([]);
      return;
    }
    try {
      const response = await apiFetch(`${w.api}/api/v1/folders`);
      if (!response.ok) return;
      const payload = await response.json();
      setFolders(payload.folders || []);
    } catch {}
  }, [w.api, w.demo]);

  useEffect(() => {
    loadFolders();
  }, [loadFolders, notes.length]);

  useEffect(() => {
    if (!w.focusedFolder) return;
    const parts = w.focusedFolder.split("/").filter(Boolean);
    setExpanded((current) => {
      const next = { ...current };
      for (let index = 1; index <= parts.length; index += 1) {
        next[parts.slice(0, index).join("/")] = true;
      }
      return next;
    });
  }, [w.focusedFolder]);

  const notesByFolder = useMemo(() => {
    const map = new Map<string, typeof notes>();
    for (const note of notes) {
      const folder = note.folder || note.path.split("/").slice(0, -1).join("/") || "inbox";
      map.set(folder, [...(map.get(folder) || []), note]);
    }
    const order = new Map(noteOrder.map((path, index) => [path, index]));
    const parseTs = (val?: string | null) => {
      if (!val) return 0;
      const ms = serverTime(val);
      return Number.isFinite(ms) ? ms : 0;
    };
    for (const [folder, items] of map) {
      map.set(folder, [...items].sort((a, b) => {
        if (vaultSort === "manual") {
          const left = order.has(a.path) ? order.get(a.path)! : Number.MAX_SAFE_INTEGER;
          const right = order.has(b.path) ? order.get(b.path)! : Number.MAX_SAFE_INTEGER;
          return left - right || a.title.localeCompare(b.title);
        }
        if (vaultSort === "recent_desc") {
          return (parseTs(b.updatedAt) - parseTs(a.updatedAt)) || a.title.localeCompare(b.title);
        }
        if (vaultSort === "recent_asc") {
          return (parseTs(a.updatedAt) - parseTs(b.updatedAt)) || a.title.localeCompare(b.title);
        }
        if (vaultSort === "content_desc") {
          return ((b.sizeBytes ?? 0) - (a.sizeBytes ?? 0)) || (parseTs(b.updatedAt) - parseTs(a.updatedAt)) || a.title.localeCompare(b.title);
        }
        if (vaultSort === "alpha_desc") {
          return b.title.localeCompare(a.title);
        }
        return a.title.localeCompare(b.title);
      }));
    }
    return map;
  }, [noteOrder, notes, vaultSort]);

  const visibleFolders = useMemo(() => {
    const merged = new Map<string, FolderInfo>();
    for (const folder of folders) merged.set(folder.path, { ...folder });
    for (const folder of notesByFolder.keys()) {
      if (!merged.has(folder)) {
        const parts = folder.split("/");
        merged.set(folder, {
          name: parts[parts.length - 1] || folder,
          path: folder,
          parent_path: parts.length > 1 ? parts.slice(0, -1).join("/") : "",
          depth: Math.max(0, parts.length - 1),
        });
      }
    }
    // Ensure ancestor folders exist in the map so subfolder hierarchy stays intact
    for (const path of [...merged.keys()]) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i += 1) {
        const ancestorPath = parts.slice(0, i).join("/");
        if (!merged.has(ancestorPath)) {
          merged.set(ancestorPath, {
            name: parts[i - 1],
            path: ancestorPath,
            parent_path: i > 1 ? parts.slice(0, i - 1).join("/") : "",
            depth: i - 1,
            has_subfolders: true,
          });
        } else {
          merged.get(ancestorPath)!.has_subfolders = true;
        }
      }
    }

    const parseTs = (val?: string | null) => {
      if (!val) return 0;
      const ms = serverTime(val);
      return Number.isFinite(ms) ? ms : 0;
    };

    // Compute aggregated metrics per folder (including subfolders and notes)
    const folderStats = new Map<string, { updatedAtMs: number; totalNotes: number; totalBytes: number }>();
    for (const folder of merged.values()) {
      let updatedAtMs = parseTs(folder.updated_at);
      let totalNotes = 0;
      let totalBytes = folder.total_size_bytes ?? 0;
      let computedNotes = 0;
      let computedBytes = 0;
      for (const [noteFolder, items] of notesByFolder.entries()) {
        if (noteFolder === folder.path || noteFolder.startsWith(`${folder.path}/`)) {
          computedNotes += items.length;
          for (const item of items) {
            const itemMs = parseTs(item.updatedAt);
            if (itemMs > updatedAtMs) updatedAtMs = itemMs;
            computedBytes += item.sizeBytes ?? 0;
          }
        }
      }
      totalNotes = Math.max(folder.total_note_count ?? 0, computedNotes);
      totalBytes = Math.max(totalBytes, computedBytes);
      folderStats.set(folder.path, { updatedAtMs, totalNotes, totalBytes });
    }

    const order = new Map(folderOrder.map((path, index) => [path, index]));
    const compareFolders = (a: FolderInfo, b: FolderInfo): number => {
      if (vaultSort === "manual") {
        const left = order.has(a.path) ? order.get(a.path)! : Number.MAX_SAFE_INTEGER;
        const right = order.has(b.path) ? order.get(b.path)! : Number.MAX_SAFE_INTEGER;
        return left - right || a.path.localeCompare(b.path);
      }
      const statA = folderStats.get(a.path) ?? { updatedAtMs: 0, totalNotes: 0, totalBytes: 0 };
      const statB = folderStats.get(b.path) ?? { updatedAtMs: 0, totalNotes: 0, totalBytes: 0 };
      if (vaultSort === "recent_desc") {
        return (statB.updatedAtMs - statA.updatedAtMs) || (statB.totalNotes - statA.totalNotes) || a.name.localeCompare(b.name);
      }
      if (vaultSort === "recent_asc") {
        const aTime = statA.updatedAtMs || Number.MAX_SAFE_INTEGER;
        const bTime = statB.updatedAtMs || Number.MAX_SAFE_INTEGER;
        return (aTime - bTime) || a.name.localeCompare(b.name);
      }
      if (vaultSort === "content_desc") {
        return (statB.totalNotes - statA.totalNotes) || (statB.totalBytes - statA.totalBytes) || (statB.updatedAtMs - statA.updatedAtMs) || a.name.localeCompare(b.name);
      }
      if (vaultSort === "alpha_desc") {
        return b.name.localeCompare(a.name);
      }
      return a.name.localeCompare(b.name);
    };

    // Hierarchical tree traversal so subfolders always stay nested directly under their parent
    const childrenByParent = new Map<string, FolderInfo[]>();
    for (const folder of merged.values()) {
      const parent = folder.parent_path ?? (folder.path.includes("/") ? folder.path.split("/").slice(0, -1).join("/") : "");
      const list = childrenByParent.get(parent) || [];
      list.push(folder);
      childrenByParent.set(parent, list);
    }
    for (const [parent, list] of childrenByParent.entries()) {
      childrenByParent.set(parent, [...list].sort(compareFolders));
    }

    const result: FolderInfo[] = [];
    const visited = new Set<string>();
    const visit = (parentPath: string) => {
      for (const child of childrenByParent.get(parentPath) || []) {
        if (visited.has(child.path)) continue;
        visited.add(child.path);
        result.push(child);
        visit(child.path);
      }
    };
    visit("");
    // Include any remaining folders whose parent was outside root
    for (const folder of [...merged.values()].sort(compareFolders)) {
      if (!visited.has(folder.path)) {
        visited.add(folder.path);
        result.push(folder);
        visit(folder.path);
      }
    }
    return result;
  }, [folderOrder, folders, notesByFolder, vaultSort]);

  async function createFolder(parentPath = "") {
    if (w.demo) return;
    const name = await askText({
      title: parentPath ? `New folder in ${parentPath}` : "New folder", label: "Folder name", action: "Create folder",
    });
    if (!name) return;
    const response = await apiFetch(`${w.api}/api/v1/folders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, parent_path: parentPath }),
    });
    if (!response.ok) {
      w.toast("Failed to create folder.", "error");
      return;
    }
    w.toast("Folder created.", "success");
    await loadFolders();
  }

  async function renameFolder(path: string, currentName: string) {
    if (w.demo) return;
    const name = await askText({ title: "Rename folder", label: "Folder name", value: currentName, action: "Rename" });
    if (!name || name === currentName) return;
    const response = await apiFetch(`${w.api}/api/v1/folders/${encodeFolder(path)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) {
      w.toast("Failed to rename folder.", "error");
      return;
    }
    w.toast("Folder renamed.", "success");
    await loadFolders();
    await w.loadAll();
  }

  async function deleteFolder(path: string) {
    if (w.demo) return;
    if (!await askConfirmation({
      title: `Delete the folder "${path}"?`, text: "Only an empty folder can be deleted.", action: "Delete folder", danger: true,
    })) return;
    const response = await apiFetch(`${w.api}/api/v1/folders/${encodeFolder(path)}`, { method: "DELETE" });
    if (!response.ok) {
      w.toast("Only empty folders can be deleted.", "error");
      return;
    }
    w.toast("Folder deleted.", "success");
    await loadFolders();
  }

  function createNoteFromSidebar() {
    onMobileClose?.();
    if (pathname === "/brain" || pathname.endsWith("/brain") || pathname === "/demo" || pathname.endsWith("/demo")) {
      w.setGraphOpen(false);
      w.createDraft();
      return;
    }
    router.push(appPath("/brain?newNote=1") as Route);
  }

  function openGraphFromSidebar() {
    onMobileClose?.();
    if (pathname === "/brain" || pathname.endsWith("/brain") || pathname === "/demo" || pathname.endsWith("/demo")) {
      w.setGraphOpen(true);
      return;
    }
    router.push(appPath("/brain?graph=open") as Route);
  }

  function openNoteFromSidebar(path: string) {
    onMobileClose?.();
    if (pathname === "/brain" || pathname.endsWith("/brain") || pathname === "/demo" || pathname.endsWith("/demo")) {
      w.setGraphOpen(false);
      void w.openNote(path);
      return;
    }
    router.push(appPath(`/brain?note=${encodeURIComponent(path)}`) as Route);
  }

  function persistFolderOrder(paths: string[]) {
    setFolderOrder(paths);
    setVaultSort("manual");
    try {
      localStorage.setItem("bb_vault_folder_order", JSON.stringify(paths));
      localStorage.setItem("bb_vault_sort", "manual");
    } catch {}
  }

  function persistNoteOrder(paths: string[]) {
    setNoteOrder(paths);
    setVaultSort("manual");
    try {
      localStorage.setItem("bb_vault_note_order", JSON.stringify(paths));
      localStorage.setItem("bb_vault_sort", "manual");
    } catch {}
  }

  function reorderFolder(sourcePath: string, targetPath: string) {
    if (!sourcePath || !targetPath || sourcePath === targetPath) return;
    const paths = visibleFolders.map((folder) => folder.path);
    const next = paths.filter((path) => path !== sourcePath);
    const targetIndex = next.indexOf(targetPath);
    next.splice(targetIndex < 0 ? next.length : targetIndex, 0, sourcePath);
    persistFolderOrder(next);
  }

  function reorderNote(sourcePath: string, targetPath: string) {
    if (!sourcePath || !targetPath || sourcePath === targetPath) return;
    const paths = notes.map((note) => note.path);
    const next = paths.filter((path) => path !== sourcePath);
    const targetIndex = next.indexOf(targetPath);
    next.splice(targetIndex < 0 ? next.length : targetIndex, 0, sourcePath);
    persistNoteOrder(next);
  }

  async function moveNoteToFolder(notePath: string, folderPath: string) {
    if (w.demo || !notePath || !folderPath) return;
    const response = await apiFetch(`${w.api}/api/v1/notes/${encodeVaultPath(notePath)}/move`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: folderPath }),
    });
    if (!response.ok) {
      w.toast("Failed to move note.", "error");
      return;
    }
    w.toast("Note moved.", "success");
    await w.loadAll();
    await loadFolders();
  }

  async function renameNoteInSidebar(notePath: string, currentTitle: string) {
    if (w.demo) return;
    const title = await askText({ title: "Rename note", label: "Title", value: currentTitle, action: "Rename" });
    if (!title || title === currentTitle) return;
    const response = await apiFetch(`${w.api}/api/v1/notes/${encodeVaultPath(notePath)}/rename`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) {
      w.toast("Failed to rename note.", "error");
      return;
    }
    const updated = await response.json();
    w.toast("Note renamed.", "success");
    await w.loadAll();
    if (w.active?.path === notePath && updated.path) {
      await w.openNote(updated.path);
    }
  }

  async function deleteNoteInSidebar(notePath: string, currentTitle: string) {
    if (w.demo) return;
    if (!await askConfirmation({
      title: `Delete "${currentTitle}"?`, text: `The file ${notePath} leaves your vault. Its place in the graph is recalculated.`, action: "Delete note", danger: true,
    })) return;
    const response = await apiFetch(`${w.api}/api/v1/notes/${encodeVaultPath(notePath)}`, { method: "DELETE" });
    if (!response.ok) {
      w.toast("Failed to delete note.", "error");
      return;
    }
    w.toast("Note deleted.", "success");
    if (w.active?.path === notePath) w.closeNote();
    await w.loadAll();
    await loadFolders();
  }

  function handleFolderDrop(event: DragEvent, targetPath: string) {
    event.preventDefault();
    setDragOverFolder("");
    const sourceFolder = event.dataTransfer.getData("application/x-berrybrain-folder");
    const sourceNote = event.dataTransfer.getData("application/x-berrybrain-note");
    if (sourceFolder) {
      reorderFolder(sourceFolder, targetPath);
      return;
    }
    if (sourceNote) void moveNoteToFolder(sourceNote, targetPath);
  }

  const pendingCount = w.jobs.filter((job) => job.status === "pending").length;
  const onHome = !w.graphOpen && !w.active && (pathname.endsWith("/brain") || pathname === "/");

  function folderIsVisible(path: string) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i += 1) {
      const ancestor = parts.slice(0, i).join("/");
      if (expanded[ancestor] === false) return false;
    }
    return true;
  }

  return (
    <>
    <nav aria-label="Workspace navigation" className="fixed inset-x-0 bottom-0 z-30 flex h-14 shrink-0 items-center justify-around border-t border-border bg-panel px-2 sm:static sm:h-auto sm:w-14 sm:flex-col sm:justify-start sm:gap-3 sm:border-r sm:border-t-0 sm:px-0 sm:py-4 lg:hidden">
      <button aria-label="Brain" title="Brain" className="bb-action p-2" onClick={async () => { await w.closeNote(); w.setGraphOpen(false); router.push(appPath("/brain") as Route); }}><Home className="size-5" /></button>
      <button aria-label="Ask" title="Ask" className="bb-action p-2" onClick={() => router.push(appPath("/ask") as Route)}><MessageSquare className="size-5" /></button>
      <button aria-label="Knowledge graph" title="Knowledge graph" className="bb-action p-2" onClick={() => { w.setGraphOpen(true); router.push(appPath("/brain?graph=open") as Route); }}><Network className="size-5" /></button>
      <button aria-label="Activity" title="Activity" className="bb-action p-2" onClick={() => router.push(appPath("/activity") as Route)}><Activity className="size-5" /></button>
      <button aria-label="New note" title="New note" className="bb-action p-2" onClick={() => { void w.createDraft(); router.push(appPath("/brain") as Route); }}><Plus className="size-5" /></button>
      <button aria-label="Settings" title="Settings" className="bb-action hidden p-2 sm:mt-auto sm:block" onClick={() => w.setSettingsOpen(true)}><Settings className="size-5" /></button>
    </nav>
    <div
      className={`fixed inset-0 z-40 bg-black/35 backdrop-blur-[1px] transition-opacity lg:hidden ${mobileOpen ? "opacity-100" : "pointer-events-none opacity-0"}`}
      onClick={onMobileClose}
      aria-hidden="true"
    />
    <aside
      className={`bb-workspace-sidebar fixed inset-y-0 left-0 z-50 flex flex-col overflow-hidden bg-panel transition-transform duration-200 lg:static lg:z-auto lg:flex-shrink-0 lg:translate-x-0 ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`}
      style={{ width: mobileOpen ? "min(86vw, 22rem)" : `${w.sidebarWidth}px` }}
      aria-label="Navigation"
      suppressHydrationWarning
    >
      <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
        <button type="button" aria-label="Go to Brain" className="bb-brand" onClick={async () => { await w.closeNote(); w.setGraphOpen(false); onMobileClose?.(); router.push(appPath("/brain") as Route); }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- a small vector mark, no optimization to do */}
          <img src={berryMark.src} alt="" className="size-8" width={32} height={33} />
          <span className="text-[1.0625rem] font-semibold tracking-tight"><span className="text-[var(--color-brand-text)]">Berry</span>Brain</span>
        </button>
        <span className="ml-auto rounded-full bg-surface px-2 py-0.5 text-2xs tabular-nums text-muted select-none" title="Version">v{appVersion}</span>
      </div>

      {w.stats && workerHeartbeatStale(w.stats) && (
        <div className="mx-3 mb-2 rounded-[var(--radius-control)] bg-warning/15 px-3 py-2 text-xs font-medium text-foreground" role="status">
          {t("workerNoHeartbeat")}
        </div>
      )}

      <div className="space-y-0.5 px-3 pb-3">
        <button type="button" className="bb-action bb-action--primary mb-2 w-full px-3 text-sm font-semibold" onClick={createNoteFromSidebar}>
          <Plus className="size-4" aria-hidden="true" />
          {t("newNote")}
        </button>
        <button type="button" className="bb-nav-item" aria-current={onHome ? "page" : undefined}
          onClick={async () => { await w.closeNote(); w.setGraphOpen(false); onMobileClose?.(); router.push(appPath("/brain") as Route); }}>
          <Home className="size-4" aria-hidden="true" /><span className="flex-1 text-left">Home</span>
        </button>
        <button type="button" className="bb-nav-item" aria-current={w.graphOpen ? "page" : undefined} onClick={openGraphFromSidebar}>
          <Network className="size-4" aria-hidden="true" /><span className="flex-1 text-left">Knowledge graph</span>
        </button>
        <button type="button" aria-label="Open Ask workspace" className="bb-nav-item" aria-current={pathname.endsWith("/ask") ? "page" : undefined}
          onClick={() => { onMobileClose?.(); router.push(appPath("/ask") as Route); }}>
          <MessageSquare className="size-4" aria-hidden="true" /><span className="flex-1 text-left">Ask</span>
        </button>
        <button type="button" className="bb-nav-item" aria-current={pathname.endsWith("/activity") ? "page" : undefined}
          onClick={() => { onMobileClose?.(); router.push(appPath("/activity") as Route); }}>
          <Activity className="size-4" aria-hidden="true" /><span className="flex-1 text-left">Activity</span>
        </button>
      </div>

      {!isDemo && <AgentDock apiUrl={w.api} onOpenMonitor={() => { onMobileClose?.(); w.setMonitorOpen(true, "live"); }} />}

      <nav className="min-h-0 flex-1 overflow-y-auto px-3 py-1">
        <div className="mb-3">
          <div className="flex items-center justify-between px-3 py-1">
            <h2 className="text-xs font-semibold text-muted">{t("vault")}</h2>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label="Sort vault"
                data-testid="vault-sort-toggle"
                data-sort-mode={vaultSort}
                className="bb-icon-button !size-7"
                onClick={cycleVaultSort}
                title={`Sort vault: ${VAULT_SORT_LABELS[vaultSort]}`}
              >
                {vaultSort === "recent_desc" || vaultSort === "content_desc" || vaultSort === "alpha_desc" ? (
                  <ArrowDown className="size-3.5" aria-hidden="true" />
                ) : vaultSort === "recent_asc" || vaultSort === "alpha_asc" ? (
                  <ArrowUp className="size-3.5" aria-hidden="true" />
                ) : (
                  <ArrowUpDown className="size-3.5" aria-hidden="true" />
                )}
              </button>
              <button type="button" className="bb-icon-button !size-7" onClick={() => createFolder()} title="Create folder" aria-label="Create folder"><FolderPlus className="size-3.5" aria-hidden="true" /></button>
            </div>
          </div>
          {visibleFolders.filter(folder => folderIsVisible(folder.path)).map(folder => {
            const folderNotes = notesByFolder.get(folder.path) || [];
            const isOpen = expanded[folder.path] ?? true;
            const depth = folder.depth ?? Math.max(0, folder.path.split("/").length - 1);
            const canToggle = folder.has_subfolders || folderNotes.length > 0;
            const folderColor = stableFolderColor(folder.path);
            return (
              <div key={folder.path} className="mb-1">
                <div
                  className={`group flex items-center gap-1 rounded-lg py-1 pr-2 text-xs text-muted hover:bg-surface/70 ${dragOverFolder === folder.path || w.focusedFolder === folder.path ? "bg-accent-soft text-foreground ring-1 ring-accent/40" : ""}`}
                  style={{ paddingLeft: `${8 + depth * 14}px` }}
                  aria-current={w.focusedFolder === folder.path ? "location" : undefined}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("application/x-berrybrain-folder", folder.path);
                  }}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragOverFolder(folder.path);
                  }}
                  onDragLeave={() => setDragOverFolder("")}
                  onDrop={(event) => handleFolderDrop(event, folder.path)}
                >
                  <button className="grid size-5 place-items-center" onClick={() => canToggle && setExpanded((current) => ({ ...current, [folder.path]: !isOpen }))} aria-label={isOpen ? "Collapse folder" : "Expand folder"}>
                    {canToggle ? (isOpen ? "▾" : "▸") : "·"}
                  </button>
                  <button className="min-w-0 flex-1 truncate text-left font-medium" onClick={() => setExpanded((current) => ({ ...current, [folder.path]: !isOpen }))}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="size-2 shrink-0 rounded-full ring-1 ring-black/10" style={{ backgroundColor: folder.kind === "vault" ? "var(--color-brand-red)" : folderColor }} aria-hidden="true" />
                      <span className="truncate" title={folder.path}>{folder.name}</span>
                    </span>
                  </button>
                  <span className="text-2xs text-muted-soft" title={`${folder.total_note_count ?? folderNotes.length} total notes`}>
                    {folder.note_count ?? folderNotes.length}
                  </span>
                  <button className="hidden rounded px-1 text-2xs text-muted-soft hover:text-foreground group-hover:inline" onClick={() => createFolder(folder.path)} title="Create subfolder">+</button>
                  {!folder.protected && <button className="hidden rounded px-1 text-2xs text-muted-soft hover:text-foreground group-hover:inline" onClick={() => renameFolder(folder.path, folder.name)}>Rename</button>}
                  {!folder.protected && <button className="hidden rounded px-1 text-2xs text-muted-soft hover:text-danger group-hover:inline" onClick={() => deleteFolder(folder.path)}>Delete</button>}
                </div>
                {isOpen && (
                  <div style={{ marginLeft: `${22 + depth * 14}px` }}>
                    {folderNotes.map(n => (
                      <div key={n.path} className="group/note flex items-center gap-1">
                        <button
                          draggable
                          className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors ${dragOverNote === n.path ? "bg-surface text-foreground" : w.active?.path === n.path ? "bg-accent-soft text-accent font-medium" : "text-muted hover:bg-surface hover:text-foreground"}`}
                          onDragStart={(event) => {
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("application/x-berrybrain-note", n.path);
                          }}
                          onDragOver={(event) => {
                            event.preventDefault();
                            setDragOverNote(n.path);
                          }}
                          onDragLeave={() => setDragOverNote("")}
                          onDrop={(event) => {
                            event.preventDefault();
                            const sourceNote = event.dataTransfer.getData("application/x-berrybrain-note");
                            setDragOverNote("");
                            reorderNote(sourceNote, n.path);
                          }}
                          onClick={() => openNoteFromSidebar(n.path)}
                        >
                          <span className="grid size-5 shrink-0 place-items-center rounded text-2xs font-medium bg-surface text-muted">{n.title[0]?.toUpperCase()}</span>
                          <span className="min-w-0 flex-1 truncate">{n.title}</span>
                          {busyNotes.get(n.path) && (
                            <span className="bb-note-agent" title={`${busyNotes.get(n.path)!.name}: ${jobLabel(busyNotes.get(n.path)!.type).toLowerCase()}`}>
                              <AgentSprite agent={busyNotes.get(n.path)!.agent} state="working" compact />
                            </span>
                          )}
                        </button>
                        <button
                          className="hidden rounded px-1 text-2xs text-muted-soft hover:bg-surface hover:text-foreground group-hover/note:inline"
                          onClick={() => renameNoteInSidebar(n.path, n.title)}
                        >
                          Rename
                        </button>
                        <button
                          className="hidden rounded px-1 text-2xs text-muted-soft hover:bg-surface hover:text-danger group-hover/note:inline"
                          onClick={() => deleteNoteInSidebar(n.path, n.title)}
                        >
                          Delete
                        </button>
                      </div>
                    ))}
                    {folderNotes.length === 0 && <div className="px-2 py-1.5 text-2xs text-muted-soft">Empty folder</div>}
                  </div>
                )}
              </div>
            );
          })}
          {visibleFolders.length === 0 && !w.notesLoaded && !w.demo && (
            <div className="space-y-2 px-3 py-1" aria-busy="true" aria-label="Loading notes">
              {[72, 56, 64, 48].map((width) => <div key={width} className="bb-skeleton h-6" style={{ width: `${width}%` }} />)}
            </div>
          )}
          {visibleFolders.length === 0 && (w.notesLoaded || w.demo) && (
            <div className="mx-2 rounded-lg border border-border/50 bg-surface/60 px-3 py-3 text-xs">
              <div className="font-medium text-foreground/80">No notes yet</div>
              <p className="mt-1 leading-5 text-muted-soft">Create a note or scan your vault to start building the graph.</p>
              <div className="mt-3 flex gap-2">
                <button className="bb-action px-2 py-1 text-2xs" onClick={createNoteFromSidebar}>New note</button>
                <button className="bb-action px-2 py-1 text-2xs" onClick={() => { onMobileClose?.(); w.scanVault(); }}>Scan</button>
              </div>
            </div>
          )}
        </div>
      </nav>

      <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2">
        <button type="button" className="flex min-w-0 items-center gap-2 rounded-[var(--radius-control)] px-1.5 py-1 text-xs text-muted hover:bg-surface hover:text-foreground"
          onClick={() => { onMobileClose?.(); w.setMonitorOpen(true, pendingCount ? "jobs" : "live"); }} title="Open Monitor">
          <span className="bb-dot" style={{ color: pendingCount ? "var(--color-warning)" : "var(--color-success)" }} aria-hidden="true" />
          <span className="truncate">{pendingCount ? `${pendingCount} ${t("pending")}` : t("saved")}</span>
        </button>
        <div className="flex items-center gap-0.5">
          {isDemo ? <span className="select-none px-1 text-2xs text-muted-soft">Demo</span> : <AccountMenu />}
          <button type="button" className="bb-icon-button" onClick={() => { onMobileClose?.(); w.setGuideOpen(true); }} aria-label="Guide" title="Guide">
            <CircleHelp className="size-4" aria-hidden="true" />
          </button>
          <button type="button" className={`bb-icon-button relative ${attentionCount ? "!text-accent-ink" : ""}`} onClick={() => { onMobileClose?.(); w.setNotificationsOpen(true); }} aria-label="Notifications" title={`${attentionCount} unread notifications`}>
            <Bell className="size-4" aria-hidden="true" />
            {attentionCount > 0 && (
              <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-accent px-1 text-[0.625rem] font-semibold leading-none text-white">{attentionCount > 99 ? "99+" : attentionCount}</span>
            )}
          </button>
          <button type="button" className="bb-icon-button" onClick={() => { onMobileClose?.(); w.setSettingsOpen(true); }} aria-label="Settings" title="Settings">
            <Settings className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
    </>
  );
}

const FOLDER_PALETTE = ["#CC4168", "#96B55C", "#6B8FAF", "#8B6F9F", "#D4A843", "#4A8F6A", "#B85C4A", "#4F7CCB"];

function stableFolderColor(folderPath: string) {
  const identity = folderPath;
  let hash = 2166136261;
  for (const character of identity) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return FOLDER_PALETTE[Math.abs(hash) % FOLDER_PALETTE.length];
}
