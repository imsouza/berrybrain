"use client";

import { AgentSprite } from "@/components/agents/agent-sprite";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Activity,
  Bell,
  BookOpen,
  Bot,
  ChartColumnStacked,
  FilePlus2,
  FileText,
  Gauge,
  GitBranch,
  HeartPulse,
  Home,
  ListChecks,
  MessageSquare,
  Network,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
} from "lucide-react";
import { t } from "@/i18n";
import { setPerformanceChoice, useLightMode } from "@/lib/performance-mode";

type MonitorTab = "live" | "agents" | "jobs" | "usage" | "health" | "logs" | "stats";

type CommandResult = {
  id: string;
  group: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  /** More words that find it, such as "sync" for Scan vault. */
  keywords?: string;
  action: () => void;
};

export type PaletteDestinations = {
  home?: () => void;
  graph?: () => void;
  ask?: (question?: string) => void;
  activity?: () => void;
  notifications?: () => void;
  monitor?: (tab: MonitorTab) => void;
  settings?: () => void;
  guide?: () => void;
};

const ICON = "size-4";

/**
 * Notes whose title or path holds every word typed, best first: a title that begins
 * with the text, then a word of the title that begins with it, then the rest.
 */
function matchNotes(notes: { title: string; path: string }[], words: string[], limit: number) {
  const phrase = words.join(" ");
  const scored: { note: { title: string; path: string }; score: number }[] = [];
  for (const note of notes) {
    const title = note.title.toLowerCase();
    const text = `${title} ${note.path.toLowerCase().replace(/[-_/.]/g, " ")}`;
    if (!words.every((word) => text.includes(word))) continue;
    const score = title.startsWith(phrase) ? 0 : title.split(/[\s\-_/]+/).some((part) => part.startsWith(words[0])) ? 1 : 2;
    scored.push({ note, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.note.title.localeCompare(b.note.title))
    .slice(0, limit)
    .map(({ note }) => note);
}

/** Every word typed must be found, in any order: "scan va" finds "Scan vault". */
function matches(item: CommandResult, words: string[]) {
  const text = `${item.label} ${item.detail || ""} ${item.keywords || ""} ${item.group}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

export function CommandPalette({
  open,
  onClose,
  onNavigate,
  onCreateNote,
  onScanVault,
  onCreateDraft,
  go = {},
  knownNotes = [],
  apiUrl
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onCreateNote?: () => void;
  onScanVault: () => void;
  onCreateDraft?: () => void;
  go?: PaletteDestinations;
  /** The notes the workspace has already listed: they are found at once, with no request. */
  knownNotes?: { title: string; path: string }[];
  apiUrl: string;
}) {
  const [query, setQuery] = useState("");
  const [textHits, setTextHits] = useState<CommandResult[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const light = useLightMode();

  const commands: CommandResult[] = useMemo(() => {
    const create = onCreateDraft || onCreateNote || (() => {});
    const run = (action?: () => void) => () => { action?.(); onClose(); };
    const list: (CommandResult | false)[] = [
      { id: "new", group: "Create", label: t("newNote"), detail: t("startDraft"), icon: <FilePlus2 className={ICON} />, keywords: "write draft create", action: run(create) },
      { id: "scan", group: "Create", label: t("scanVault"), detail: t("syncVault"), icon: <RefreshCw className={ICON} />, keywords: "sync files disk", action: run(onScanVault) },
      Boolean(go.home) && { id: "home", group: "Go to", label: "Home", icon: <Home className={ICON} />, action: run(go.home) },
      Boolean(go.graph) && { id: "graph", group: "Go to", label: "Knowledge graph", icon: <Network className={ICON} />, keywords: "nodes map", action: run(go.graph) },
      Boolean(go.ask) && { id: "ask", group: "Go to", label: "Ask", detail: "Questions answered from your notes", icon: <MessageSquare className={ICON} />, keywords: "question chat", action: run(() => go.ask?.()) },
      Boolean(go.activity) && { id: "activity", group: "Go to", label: "Activity", icon: <Activity className={ICON} />, keywords: "history timeline", action: run(go.activity) },
      Boolean(go.notifications) && { id: "notifications", group: "Go to", label: "Notifications", icon: <Bell className={ICON} />, keywords: "alerts", action: run(go.notifications) },
      Boolean(go.monitor) && { id: "live", group: "Agents and system", label: "Live agents", detail: "What each agent does now", icon: <GitBranch className={ICON} />, keywords: "monitor sprites berries lanes", action: run(() => go.monitor?.("live")) },
      Boolean(go.monitor) && { id: "agents", group: "Agents and system", label: "Agents", icon: <Bot className={ICON} />, keywords: "monitor", action: run(() => go.monitor?.("agents")) },
      Boolean(go.monitor) && { id: "jobs", group: "Agents and system", label: "Jobs", detail: "Queue, failures and retries", icon: <ListChecks className={ICON} />, keywords: "monitor queue failed retry", action: run(() => go.monitor?.("jobs")) },
      Boolean(go.monitor) && { id: "usage", group: "Agents and system", label: "AI usage", detail: "Tokens, local and cloud", icon: <ChartColumnStacked className={ICON} />, keywords: "monitor tokens cost cloud local", action: run(() => go.monitor?.("usage")) },
      Boolean(go.monitor) && { id: "health", group: "Agents and system", label: "Health", icon: <HeartPulse className={ICON} />, keywords: "monitor worker status", action: run(() => go.monitor?.("health")) },
      Boolean(go.settings) && { id: "settings", group: "Preferences", label: "Settings", icon: <Settings className={ICON} />, keywords: "preferences theme provider model", action: run(go.settings) },
      { id: "performance", group: "Preferences", label: light ? "Turn performance mode off" : "Turn performance mode on", detail: light ? "Bring back animations and effects" : "A lighter interface for a slow computer", icon: <Gauge className={ICON} />, keywords: "performance light slow animations", action: run(() => setPerformanceChoice(light ? "off" : "on")) },
      Boolean(go.guide) && { id: "guide", group: "Preferences", label: "Guide", detail: "How BerryBrain works", icon: <BookOpen className={ICON} />, keywords: "help tour", action: run(go.guide) },
    ];
    return list.filter((item): item is CommandResult => Boolean(item));
  }, [go, light, onClose, onCreateDraft, onCreateNote, onScanVault]);

  const trimmed = query.trim();
  const titleHits: CommandResult[] = useMemo(() => {
    if (!trimmed) return [];
    return matchNotes(knownNotes, trimmed.toLowerCase().split(/\s+/), 6).map((note) => ({
      id: `note-${note.path}`,
      group: "Notes",
      label: note.title,
      detail: note.path,
      icon: <FileText className={ICON} />,
      action: () => { onNavigate(note.path); onClose(); },
    }));
  }, [knownNotes, onClose, onNavigate, trimmed]);
  const results = useMemo(() => {
    if (!trimmed) return commands;
    const words = trimmed.toLowerCase().split(/\s+/);
    const found = commands.filter((item) => matches(item, words));
    const listed = new Set(titleHits.map((item) => item.id));
    const inText = textHits.filter((item) => !listed.has(item.id));
    const ask: CommandResult[] = go.ask
      ? [{ id: "ask-query", group: "Ask", label: `Ask BerryBrain: “${trimmed}”`, icon: <Sparkles className={ICON} />, action: () => { go.ask?.(trimmed); onClose(); } }]
      : [];
    return [...titleHits, ...found, ...inText, ...ask];
  }, [commands, go, onClose, textHits, titleHits, trimmed]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
    }
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const focusSearch = () => inputRef.current?.focus({ preventScroll: true });
    const keepFocusInside = (event: FocusEvent) => {
      if (!dialogRef.current?.contains(event.target as Node)) focusSearch();
    };
    focusSearch();
    const frame = requestAnimationFrame(focusSearch);
    const settleTimer = window.setTimeout(focusSearch, 250);
    document.addEventListener("focusin", keepFocusInside);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settleTimer);
      document.removeEventListener("focusin", keepFocusInside);
    };
  }, [open]);

  useEffect(() => {
    setSelectedIndex(0);
    // Titles are matched here at once. The server, which reads the text of the notes
    // and is slower, is asked only for three letters or more, after a pause in typing.
    if (!open || trimmed.length < 3 || apiUrl === "__demo__") {
      setTextHits([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`${apiUrl}/api/v1/search?q=${encodeURIComponent(trimmed)}&limit=6`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        setTextHits((data.results || []).map((r: { title: string; path: string }) => ({
          id: `note-${r.path}`,
          group: "Found in note text",
          label: r.title,
          detail: r.path,
          icon: <FileText className={ICON} />,
          action: () => { onNavigate(r.path); onClose(); },
        })));
      } catch {
        if (!cancelled) setTextHits([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 320);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [apiUrl, onClose, onNavigate, open, trimmed]);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((i) => (i + 1) % Math.max(1, results.length));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((i) => (i - 1 + results.length) % Math.max(1, results.length));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      results[Math.min(selectedIndex, results.length - 1)]?.action();
    }
  }

  if (!open) return null;

  const groups: { name: string; items: { item: CommandResult; index: number }[] }[] = [];
  results.forEach((item, index) => {
    const last = groups[groups.length - 1];
    if (last?.name === item.group) last.items.push({ item, index });
    else groups.push({ name: item.group, items: [{ item, index }] });
  });
  const active = results[selectedIndex];

  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-[70] flex items-start justify-center px-3 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onKeyDown={handleKeyDown}
    >
      <div className="bb-overlay-backdrop fixed inset-0" onClick={onClose} aria-hidden="true" />
      <div className="bb-palette relative w-full max-w-xl overflow-hidden">
        <div className="flex items-center gap-3 border-b border-border px-4">
          <Search className="size-[1.125rem] shrink-0 text-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            className="h-14 min-w-0 flex-1 bg-transparent text-[0.9375rem] outline-none placeholder:text-muted-soft"
            placeholder={t("searchPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t("search")}
            role="combobox"
            aria-expanded="true"
            aria-controls="bb-palette-list"
            aria-activedescendant={active ? `bb-palette-${active.id}` : undefined}
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
          {loading && <span className="bb-dot bb-dot--live" style={{ color: "var(--color-accent)" }} aria-label="Searching notes" />}
          <kbd className="bb-kbd">Esc</kbd>
        </div>

        <div ref={listRef} id="bb-palette-list" className="max-h-[min(60vh,26rem)] overflow-y-auto overscroll-contain p-1.5" role="listbox" aria-label="Commands and notes">
          {results.length ? groups.map((group) => (
            <div key={group.name} role="group" aria-label={group.name} className="pb-1">
              <div className="px-2.5 pb-1 pt-2 text-xs font-medium text-muted-soft" aria-hidden="true">{group.name}</div>
              {group.items.map(({ item, index }) => (
                <div
                  key={item.id}
                  id={`bb-palette-${item.id}`}
                  role="option"
                  aria-selected={index === selectedIndex}
                  className="bb-palette__option"
                  onClick={item.action}
                  onMouseMove={() => { if (index !== selectedIndex) setSelectedIndex(index); }}
                >
                  <span className="bb-palette__icon" aria-hidden="true">{item.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">{item.label}</span>
                    {item.detail && <span className="block truncate text-xs text-muted">{item.detail}</span>}
                  </span>
                  {index === selectedIndex && <kbd className="bb-kbd" aria-hidden="true">Enter</kbd>}
                </div>
              ))}
            </div>
          )) : (
            <div className="flex flex-col items-center gap-1 px-4 py-6 text-center">
              <AgentSprite agent="researcher" state={loading ? "working" : "idle"} />
              <p className="text-sm text-muted" role="status">{loading ? "Searching notes…" : t("noResults")}</p>
            </div>
          )}
        </div>

        <div className="flex items-center gap-4 border-t border-border bg-surface/60 px-4 py-2 text-xs text-muted" aria-hidden="true">
          <span className="hidden whitespace-nowrap sm:inline"><kbd className="bb-kbd">↑</kbd> <kbd className="bb-kbd">↓</kbd> to move</span>
          <span className="hidden whitespace-nowrap sm:inline"><kbd className="bb-kbd">Enter</kbd> to open</span>
          <span className="sm:ml-auto">Type to search your notes</span>
        </div>
      </div>
    </div>
  );
}
