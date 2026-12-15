"use client";

import { WorkspaceProvider, useWorkspace, appPath, type MonitorTab } from "@/contexts/workspace-context";
import { measureDevice } from "@/lib/performance-mode";
import { RequiredAiSetup } from "./required-ai-setup";
import { UserQuestions } from "@/components/ui/ask-user";
import { AgentDetailsHost } from "@/components/agents/agent-details";
import { WorkspaceSidebar } from "./sidebar/workspace-sidebar";
import { NoteEditor } from "./editor/note-editor";
import type { EditorSelectionContext } from "./ask-editor-diff-plan";
import { HomeView } from "./home/home-view";
import { RightPanel } from "./panel/right-panel";
import { ResizeHandle } from "./sidebar/resize-handle";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { CircleHelp, Menu, Network, Settings, Sparkles, X } from "lucide-react";

const CommandPalette = dynamic(() => import("./command-palette").then((module) => module.CommandPalette));
const ObservabilityPanel = dynamic(() => import("./observability-panel").then((module) => module.ObservabilityPanel));
const loadSettingsPanel = () =>
  import("./settings-panel").then((module) => module.SettingsPanel);
const SettingsPanel = dynamic(loadSettingsPanel, {
  loading: () => (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
      <div
        role="dialog"
        aria-label="Settings"
        aria-modal="true"
        className="w-full max-w-4xl rounded-lg border border-border bg-panel px-5 py-4 text-sm text-muted shadow-xl"
      >
        Loading settings...
      </div>
    </div>
  ),
});
const GuidePanel = dynamic(() => import("./guide-panel").then((module) => module.GuidePanel));
const NotificationsPopover = dynamic(() => import("./notifications-popover").then((module) => module.NotificationsPopover));
const OnboardingModal = dynamic(() => import("./onboarding-modal").then((module) => module.OnboardingModal));
const loadGraphScreen = () =>
  import("./graph-screen").then((module) => module.GraphScreen);

const GraphScreen = dynamic(
  loadGraphScreen,
  {
    ssr: false,
    loading: () => <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted">Loading graph...</div>,
  },
);

function Shell({ children }: { children?: ReactNode }) {
  const w = useWorkspace();
  const router = useRouter();
  const pathname = usePathname();
  const isDemo = pathname === "/demo" || pathname.endsWith("/demo");
  const isAskPage = pathname === "/ask" || pathname.endsWith("/ask");
  const [askInitialQuery, setAskInitialQuery] = useState("");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [editorAskOpen, setEditorAskOpen] = useState(false);
  const [editorSelection, setEditorSelection] = useState<EditorSelectionContext | null>(null);
  const [editorContextScope, setEditorContextScope] = useState<"saved_note" | "selection" | "vault">("saved_note");
  const [editorPromptSeed, setEditorPromptSeed] = useState("");
  const [focusedGraphNodeId, setFocusedGraphNodeId] = useState("");
  const editorCommitDraftRef = useRef<((nextText: string) => void) | null>(null);

  const registerEditorCommitDraft = useCallback((fn: ((nextText: string) => void) | null) => {
    editorCommitDraftRef.current = fn;
  }, []);

  useEffect(() => {
    setEditorAskOpen(false);
    setEditorSelection(null);
    setEditorContextScope("saved_note");
    setEditorPromptSeed("");
  }, [w.active?.path]);

  useEffect(() => {
    if (!/\/(brain|demo)\/?$/.test(pathname)) w.setGraphOpen(false);
    const params = new URLSearchParams(window.location.search);
    if (params.get("settings") === "open") w.setSettingsOpen(true);
    setAskInitialQuery(params.get("q")?.trim() || "");
    const notePath = params.get("note");
    const vaultPath = params.get("vault")?.trim();
    const newNote = params.get("newNote");
    if (notePath) {
      const url = new URL(window.location.href);
      url.searchParams.delete("note");
      window.history.replaceState({}, "", url.toString());
      w.openNote(notePath);
    }
    if (vaultPath) {
      const url = new URL(window.location.href);
      url.searchParams.delete("vault");
      window.history.replaceState({}, "", url.toString());
      w.setGraphOpen(false);
      w.setFocusedFolder(vaultPath);
    }
    if (newNote === "1") {
      const url = new URL(window.location.href);
      url.searchParams.delete("newNote");
      window.history.replaceState({}, "", url.toString());
      w.createDraft();
    }
    const graph = params.get("graph");
    if (graph === "open" || graph === "1") {
      w.setGraphOpen(true);
    }
    const focusNode = params.get("focusNode")?.trim();
    if (focusNode) {
      const url = new URL(window.location.href);
      url.searchParams.delete("focusNode");
      window.history.replaceState({}, "", url.toString());
      setFocusedGraphNodeId(focusNode);
      w.setGraphOpen(true);
    }
    const monitor = params.get("monitor");
    const monitorTabs: MonitorTab[] = ["live", "agents", "jobs", "usage", "health", "logs", "stats"];
    if (monitor === "open" || monitorTabs.includes(monitor as MonitorTab)) {
      w.setMonitorOpen(true, monitor === "open" ? "live" : monitor as MonitorTab);
      const url = new URL(window.location.href);
      url.searchParams.delete("monitor");
      window.history.replaceState({}, "", url.toString());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  useEffect(() => {
    // The automatic performance mode looks at how fast this device draws, once it is idle.
    void measureDevice();
  }, []);
  useEffect(() => {
    router.prefetch(appPath("/ask") as Route);
    router.prefetch(appPath("/activity") as Route);
    const preloadWorkspaceTools = () => {
      void Promise.all([loadGraphScreen(), loadSettingsPanel()]);
    };
    const idleId = window.requestIdleCallback?.(preloadWorkspaceTools, { timeout: 2500 });
    const timeoutId = idleId === undefined ? window.setTimeout(preloadWorkspaceTools, 1200) : undefined;
    return () => {
      if (idleId !== undefined) window.cancelIdleCallback?.(idleId);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
  }, [router]);
  return (
    <main className="bb-workspace flex h-[100dvh] overflow-hidden bg-background pb-14 text-foreground sm:pb-0">
      {w.cmdOpen && <CommandPalette open onClose={() => w.setCmdOpen(false)} onNavigate={w.openNote} onCreateNote={() => w.createDraft()} onScanVault={w.scanVault} onCreateDraft={() => w.createDraft()} apiUrl={w.api} knownNotes={w.notes} go={{
        home: () => { w.closeNote(); w.setGraphOpen(false); router.push(appPath("/brain") as Route); },
        graph: () => w.setGraphOpen(true),
        ask: (question) => router.push(appPath(`/ask${question ? `?q=${encodeURIComponent(question)}` : ""}`) as Route),
        activity: () => router.push(appPath("/activity") as Route),
        notifications: () => router.push(appPath("/notifications") as Route),
        monitor: (tab) => w.setMonitorOpen(true, tab),
        settings: () => w.setSettingsOpen(true),
        guide: () => w.setGuideOpen(true),
      }} />}
      {w.monitorOpen && <ObservabilityPanel open initialTab={w.monitorTab} apiUrl={w.api} onOpenNote={(path) => { w.setMonitorOpen(false); void w.openNote(path); }} onClose={() => w.setMonitorOpen(false)} />}
      {w.settingsOpen && <SettingsPanel open onClose={() => w.setSettingsOpen(false)} apiUrl={w.api} />}
      {w.guideOpen && <GuidePanel
        open={w.guideOpen}
        onClose={() => w.setGuideOpen(false)}
        onViewTour={() => setTourOpen(true)}
      />}
      {w.notificationsOpen && <NotificationsPopover open onClose={() => w.setNotificationsOpen(false)} apiUrl={w.api} />}
      <OnboardingModal
        demo={isDemo}
        open={tourOpen}
        onOpenChange={setTourOpen}
      />
      <RequiredAiSetup demo={isDemo} />
      <AgentDetailsHost apiUrl={w.api} onOpenNote={(path) => { w.setMonitorOpen(false); void w.openNote(path); }} />
      <UserQuestions />

      {w.toasts.length > 0 && (
        <div className="fixed bottom-[4.5rem] right-4 z-50 flex flex-col gap-2 sm:bottom-4" role="alert" aria-live="polite">
          {w.toasts.map(t => <div key={t.id} className={`animate-slide-up rounded-xl px-3 py-2 text-sm shadow-md ${t.kind === "error" ? "bg-danger text-white" : t.kind === "success" ? "bg-accent/90 text-white" : "bg-panel/90 text-foreground ring-1 ring-border/50"}`}>{t.text}</div>)}
        </div>
      )}

      <WorkspaceSidebar mobileOpen={mobileNavOpen} onMobileClose={() => setMobileNavOpen(false)} />
      <ResizeHandle />

       <section className="min-w-0 flex-1 flex flex-col">
        <MobileWorkspaceBar onMenu={() => setMobileNavOpen(true)} />
        {isDemo && <DemoNotice />}
        {isAskPage ? (
          <GraphScreen
            apiUrl={w.api}
            askOnly
            autoFocusAsk
            autoSubmitAsk={Boolean(askInitialQuery)}
            initialAskQuery={askInitialQuery}
            onClose={() => router.push(appPath("/brain") as Route)}
            onOpenHome={() => router.push(appPath("/brain") as Route)}
            onOpenGraph={() => router.push(appPath("/brain?graph=open") as Route)}
            onOpenSettings={() => w.setSettingsOpen(true)}
            onNavigate={(path) => { void w.openNote(path); router.push(appPath("/brain") as Route); }}
          />
        ) : w.graphOpen ? (
          <GraphScreen apiUrl={w.api} autoFocusAsk={w.askRequested} initialAskQuery={w.askQuery} focusNodeId={focusedGraphNodeId} onFocusNodeConsumed={() => setFocusedGraphNodeId("")} onAskFocused={w.consumeAskRequest} onClose={() => w.setGraphOpen(false)} onOpenSettings={() => w.setSettingsOpen(true)} onNavigate={(path) => { w.setGraphOpen(false); w.openNote(path); }} />
        ) : children ? children : w.active ? (
          <NoteEditor
            onOpenAsk={(selection) => {
              if (selection) {
                setEditorSelection(selection);
                setEditorContextScope("selection");
              } else {
                setEditorContextScope("saved_note");
              }
              setEditorPromptSeed("");
              setEditorAskOpen(true);
            }}
            onSelectionChange={setEditorSelection}
            onRegisterCommitDraft={registerEditorCommitDraft}
          />
        ) : (
          <HomeView />
        )}
      </section>

      {editorAskOpen && w.active && !isAskPage && !w.graphOpen && (() => {
        const activeNote = w.active;
        const isUnsavedDraft = w.draft !== activeNote.content;
        const activeSelection =
          editorSelection && editorSelection.notePath === activeNote.path && editorSelection.text.trim()
            ? editorSelection
            : null;
        const currentFolder = activeNote.folder || (activeNote.path.includes("/") ? activeNote.path.slice(0, activeNote.path.lastIndexOf("/")) : "inbox");
        const baseQuery = editorPromptSeed || (
          editorContextScope === "selection" && activeSelection
            ? `About the selected passage of the note "${activeNote.title}" (${activeSelection.isUnsavedDraft ? "unsaved local draft" : `saved revision ${(activeSelection.noteRevision || "local").slice(0, 8)}`}): "${activeSelection.text.slice(0, 400)}" — `
            : editorContextScope === "vault"
              ? `Considering the folder "${currentFolder}" and the note "${activeNote.title}": `
              : `About the note "${activeNote.title}": `
        );
        const buildIntentPrompt = (intent: "explain" | "summarize" | "reorganize" | "connections" | "suggest") => {
          const targetDesc =
            editorContextScope === "selection" && activeSelection
              ? `the selected passage ("${activeSelection.text.slice(0, 400)}") of the note "${activeNote.title}"`
              : editorContextScope === "vault"
                ? `the note "${activeNote.title}" in the context of "${currentFolder}"`
                : `the note "${activeNote.title}"`;
          switch (intent) {
            case "explain":
              return `Explain ${targetDesc} using the verified sources.`;
            case "summarize":
              return `Summarize ${targetDesc}, highlighting the main points.`;
            case "reorganize":
              return `Reorganize ${targetDesc} into clear Markdown sections.`;
            case "connections":
              return `Which verified connections does the graph have for ${targetDesc}?`;
            case "suggest":
              return `Suggest a grounded addition to ${targetDesc}.`;
          }
        };
        return (
          <aside className="fixed inset-y-0 right-0 z-40 flex w-full flex-col border-l border-border bg-background shadow-2xl lg:w-[min(620px,65vw)]" aria-label="Ask BerryBrain beside note">
            <div className="flex shrink-0 items-center gap-3 border-b border-border bg-panel px-4 py-3">
              <Sparkles className="size-4 shrink-0 text-accent" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted">Ask beside the note</p>
                <h2 className="truncate text-[0.9375rem] font-semibold">{activeNote.title}</h2>
              </div>
              <span className="bb-chip shrink-0 font-mono !text-xs" title="Ask reads the saved version of the note">
                {isUnsavedDraft
                  ? `Unsaved draft · base rev ${(activeNote.content_hash || "local").slice(0, 8)}`
                  : `Saved rev ${(activeNote.content_hash || "local").slice(0, 8)}`}
              </span>
              <button type="button" className="bb-icon-button" onClick={() => setEditorAskOpen(false)} aria-label="Close Ask panel"><X className="size-[1.125rem]" aria-hidden="true" /></button>
            </div>
            <div className="shrink-0 space-y-2.5 border-b border-border bg-surface/50 px-4 py-3">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Ask context scope">
                <span className="w-16 shrink-0 text-xs text-muted">Context</span>
                <button
                  type="button"
                  aria-pressed={editorContextScope === "saved_note"}
                  className="bb-chip"
                  onClick={() => { setEditorContextScope("saved_note"); setEditorPromptSeed(""); }}
                >
                  Saved note
                </button>
                <button
                  type="button"
                  aria-pressed={editorContextScope === "vault"}
                  className="bb-chip"
                  onClick={() => { setEditorContextScope("vault"); setEditorPromptSeed(""); }}
                >
                  Current vault/folder ({currentFolder})
                </button>
                <button
                  type="button"
                  disabled={!activeSelection}
                  aria-pressed={editorContextScope === "selection"}
                  className="bb-chip disabled:opacity-45"
                  onClick={() => { if (activeSelection) { setEditorContextScope("selection"); setEditorPromptSeed(""); } }}
                >
                  {activeSelection
                    ? `Selection (${activeSelection.text.length} chars · ${activeSelection.isUnsavedDraft ? "unsaved draft" : "saved"})`
                    : "Selection (none)"}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Editor Ask actions">
                <span className="w-16 shrink-0 text-xs text-muted">Ask to</span>
                {(
                  [
                    ["explain", "Explain"],
                    ["summarize", "Summarize"],
                    ["reorganize", "Reorganize"],
                    ["connections", "Connections"],
                    ["suggest", "Suggest"],
                  ] as const
                ).map(([intent, label]) => (
                  <button
                    key={intent}
                    type="button"
                    className="bb-action h-8 px-3 text-sm"
                    onClick={() => setEditorPromptSeed(buildIntentPrompt(intent))}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted">Only saved BerryBrain content is retrieved. Unsaved editor text is not sent automatically.</p>
            </div>
            <GraphScreen
              key={activeNote.path}
              apiUrl={w.api}
              askOnly
              autoFocusAsk
              initialAskQuery={baseQuery}
              editorTarget={{
                notePath: activeNote.path,
                noteTitle: activeNote.title,
                noteRevision: activeNote.content_hash || "",
                draft: w.draft,
                isUnsavedDraft,
                selection: activeSelection,
                applyDraft: (nextText: string) => {
                  if (editorCommitDraftRef.current) {
                    editorCommitDraftRef.current(nextText);
                  } else {
                    w.setDraft(nextText);
                  }
                },
              }}
              onClose={() => setEditorAskOpen(false)}
              onOpenHome={() => setEditorAskOpen(false)}
              onOpenGraph={() => { setEditorAskOpen(false); w.setGraphOpen(true); }}
              onOpenSettings={() => w.setSettingsOpen(true)}
              onNavigate={(path) => { setEditorAskOpen(false); void w.openNote(path); }}
            />
          </aside>
        );
      })()}

      {w.rightOpen && (
        <>
          <div className="fixed inset-0 z-30 bg-black/30 backdrop-blur-[1px] lg:hidden" onClick={() => w.setRightOpen(false)} aria-hidden="true" />
          <RightPanel />
        </>
      )}
    </main>
  );
}

export function NoteWorkspace({ children }: { children?: ReactNode }) {
  const pathname = usePathname();
  const isDemo = pathname === "/demo" || pathname.endsWith("/demo");
  return <WorkspaceProvider demo={isDemo}><Shell>{children}</Shell></WorkspaceProvider>;
}

function DemoNotice() {
  const go = (path: string) => { window.location.href = appPath(path); };
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-border/50 bg-accent-soft/40 px-4 py-2.5 text-sm">
      <span className="text-muted">Demo is read-only. Set up a local instance to use all features.</span>
      <div className="ml-auto flex gap-2">
        <button className="bb-action px-3 py-1 text-xs font-medium" onClick={() => go("/login")}>Login</button>
        <button className="bb-action px-3 py-1 text-xs font-medium" onClick={() => go("/setup")}>Setup</button>
      </div>
    </div>
  );
}

function MobileWorkspaceBar({ onMenu }: { onMenu: () => void }) {
  const w = useWorkspace();
  const title = w.graphOpen ? "Knowledge Graph" : w.active?.title || "BerryBrain";

  return (
    <div className="bb-mobile-bar flex h-12 shrink-0 items-center gap-2 bg-panel px-3 lg:hidden">
      <button className="rounded-lg p-2 text-muted hover:bg-surface hover:text-foreground" onClick={onMenu} aria-label="Open navigation">
        <Menu className="size-5" aria-hidden="true" />
      </button>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{title}</div>
        <div className="text-2xs text-muted-soft">{w.jobs.filter((job) => job.status === "pending").length ? "Processing queue active" : "Saved workspace"}</div>
      </div>
      <button className="rounded-lg p-2 text-muted hover:bg-surface hover:text-foreground" onClick={() => w.setGraphOpen(!w.graphOpen)} aria-label="Toggle graph">
        <Network className="size-4" aria-hidden="true" />
      </button>
      <button className="rounded-lg p-2 text-muted hover:bg-surface hover:text-foreground" onClick={() => w.setGuideOpen(true)} aria-label="Open guide">
        <CircleHelp className="size-4" aria-hidden="true" />
      </button>
      <button className="rounded-lg p-2 text-muted hover:bg-surface hover:text-foreground" onClick={() => w.setSettingsOpen(true)} aria-label="Open settings">
        <Settings className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
