"use client";

import Image from "next/image";
import berrylogo from "../../../public/berrylogo.png";
import packageMetadata from "../../../package.json";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
} from "lucide-react";
import { readCsrf } from "@/components/public-site/user-menu";
import { getApiUrl, appPath, appRoute } from "@/contexts/workspace-context";

const GITHUB_URL = "https://github.com/imsouza/berrybrain";
const APP_VERSION = process.env.NEXT_PUBLIC_BERRYBRAIN_VERSION || packageMetadata.version;
const SUPPORT_EMAIL = process.env.NEXT_PUBLIC_BERRYBRAIN_SUPPORT_EMAIL || "support email not configured";
const supportText = (prefix: string) => `${prefix} ${SUPPORT_EMAIL}.`;

const legalContent: Record<string, { title: string; body: string[] }> = {
  security: {
    title: "Security model",
    body: [
      "BerryBrain uses single local owner setup, secure session cookies, CSRF protection, rate limits, progressive lockout, and security audit events.",
      "Passwords use Argon2id when the production dependency set is installed.",
      "Sensitive operations require an authenticated local owner session.",
      "Security controls are designed to resist high-rate and replayed requests from any interception tool. The system blocks behavior, not tool names.",
      "Recommended production settings include HTTPS-only secure cookies, restricted CORS origins, a strong session secret, and a reverse proxy that exposes only the web entrypoint publicly.",
    ],
  },
  privacy: {
    title: "Privacy",
    body: [
      "BerryBrain is local-first. User notes remain in the configured vault unless the user enables external providers.",
      "When cloud AI, email, or external enrichment is configured, BerryBrain records provider, model, purpose, status, and evidence so the user can understand what left the local system.",
      "Provider API keys are stored server-side, encrypted at rest, and masked in client responses.",
      "Account data is separated from note content. Security events may include timestamps, IP-derived request metadata, session state, and administrative actions needed to protect the service.",
      "Knowledge data is processed to build notes, concepts, graph edges, insights, and retrieval indexes. The product should never hide whether a result came from local processing or a configured external provider.",
      supportText("For privacy requests, contact"),
    ],
  },
  "gdpr-lgpd": {
    title: "GDPR and LGPD",
    body: [
      "BerryBrain is designed around data minimization, transparency, and user-controlled processing. Notes and graph data are treated as personal knowledge data.",
      "Self-hosted operators control access, correction, export, and deletion of their local instance data. Local vault files remain under the operator's storage control.",
      "Processing purposes include local authentication, instance security, note indexing, graph construction, retrieval, insight generation, and optional provider integrations configured by the local owner.",
      "For LGPD and GDPR requests, include enough context to verify ownership. Do not include passwords, API keys, tokens, or private notes in email.",
      supportText("Privacy and data protection contact:"),
    ],
  },
  terms: {
    title: "Terms",
    body: [
      "BerryBrain is a knowledge system for personal study, research, and note organization. Users are responsible for the material they store and process.",
      "The system may use local or configured cloud providers. Provider use must be configured by the local owner.",
      "Users should not store content they do not have the right to process. Automated insights, graph connections, and generated summaries are assistance outputs and should be reviewed before relying on them.",
      "Account misuse, abuse automation, credential stuffing, or attempts to bypass protective controls may lead to local lockout or instance restrictions.",
      supportText("Support and account requests:"),
    ],
  },
  contact: {
    title: "Contact",
    body: [
      supportText("For support, security reports, privacy requests, or project questions, contact"),
      "Please do not send passwords, API keys, private notes, or recovery codes by email.",
      "For support, include the page, browser, approximate time, and what action failed. For security reports, include reproducible steps and impact without accessing data that is not yours.",
      "For privacy requests, include enough context for the self-hosted operator or maintainer to understand the request.",
    ],
  },
};

const footerGroups = [
  {
    title: "Product",
    links: [
      ["Overview", "/"],
      ["Docs & FAQ", "/docs"],
      ["FAQ", "/docs#faq"],
      ["Open BerryBrain", "/brain"],
      ["GitHub", GITHUB_URL],
      ["♥ Donate", "https://ko-fi.com/berrybrain"],
    ],
  },
  {
    title: "Trust",
    links: [
      ["Security", "legal:security"],
      ["Privacy", "legal:privacy"],
      ["GDPR/LGPD", "legal:gdpr-lgpd"],
    ],
  },
  {
    title: "Company",
    links: [
      ["Terms", "legal:terms"],
      ["Contact", "legal:contact"],
    ],
  },
] as const;

const LegalModalContext = createContext<(key: string) => void>(() => {});

export function useLegalModal() {
  return useContext(LegalModalContext);
}

function LegalModal({ open, onClose }: { open: string | null; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const content = open ? legalContent[open] : null;

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && content) {
      if (!el.open) el.showModal();
    } else {
      if (el.open) el.close();
    }
  }, [open, content]);

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
      className="m-auto w-full max-w-2xl rounded-lg border border-border bg-panel p-0 backdrop:bg-black/50"
    >
      {content && (
        <div className="max-h-[70vh] overflow-y-auto p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold tracking-tight">{content.title}</h2>
            <button onClick={onClose} className="rounded-md p-1 text-muted hover:text-foreground">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="size-5">
                <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
              </svg>
            </button>
          </div>
          <div className="mt-5 space-y-4 text-sm leading-7 text-muted">
            {content.body.map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        </div>
      )}
    </dialog>
  );
}

type PublicAccessState = "checking" | "setup" | "configured" | "authenticated";

type PublicAccessValue = {
  state: PublicAccessState;
  loggingOut: boolean;
  logout: () => Promise<void>;
};

const PublicAccessContext = createContext<PublicAccessValue>({
  state: "checking",
  loggingOut: false,
  logout: async () => undefined,
});

function usePublicAccess() {
  return useContext(PublicAccessContext);
}

export function PublicShell({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [modal, setModal] = useState<string | null>(null);
  const [accessState, setAccessState] = useState<PublicAccessState>("checking");
  const [loggingOut, setLoggingOut] = useState(false);
  const apiUrl = getApiUrl();
  const openModal = useCallback((key: string) => setModal(key), []);
  const closeModal = useCallback(() => setModal(null), []);

  useEffect(() => {
    let alive = true;
    async function loadAccess() {
      try {
        const setupResponse = await fetch(`${apiUrl}/api/v1/setup/status`, {
          credentials: "include",
        });
        if (!setupResponse.ok) throw new Error("Setup status unavailable");
        const setup = await setupResponse.json();
        if (!alive) return;
        if (setup.needsSetup) {
          setAccessState("setup");
          return;
        }
        const meResponse = await fetch(`${apiUrl}/api/v1/auth/me`, {
          credentials: "include",
        });
        if (alive) setAccessState(meResponse.ok ? "authenticated" : "configured");
      } catch {
        if (alive) setAccessState("configured");
      }
    }
    loadAccess();
    return () => {
      alive = false;
    };
  }, [apiUrl]);

  const logout = useCallback(async () => {
    setLoggingOut(true);
    try {
      await fetch(`${apiUrl}/api/v1/auth/logout`, {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRF-Token": readCsrf() },
      });
    } finally {
      window.location.href = appPath("/");
    }
  }, [apiUrl]);

  return (
    <PublicAccessContext.Provider value={{ state: accessState, loggingOut, logout }}>
      <LegalModalContext.Provider value={openModal}>
        <main className="min-h-screen overflow-x-clip bg-background text-foreground">
          <header className="sticky top-0 z-40 border-b border-border/80 bg-background/95 backdrop-blur">
            <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-5 py-2.5 md:px-8">
              <a href={appPath("/")} aria-label="BerryBrain" className="flex items-center gap-3">
                <Image src={berrylogo} alt="BerryBrain" width={52} height={52} className="rounded-md" sizes="52px" />
              </a>
              <div className="flex items-center gap-2">
                {accessState === "checking" ? (
                  <span
                    className="h-8 w-24 animate-pulse rounded-md bg-surface"
                    role="status"
                    aria-label="Checking access"
                  />
                ) : accessState === "setup" ? (
                  <a href={appPath("/setup")} className="bb-action bb-action--primary inline-flex px-3.5 py-2 text-xs font-semibold">
                    Setup
                  </a>
                ) : accessState === "authenticated" ? (
                  <button
                    type="button"
                    onClick={logout}
                    disabled={loggingOut}
                    className="bb-action inline-flex px-3.5 py-2 text-xs font-semibold"
                  >
                    {loggingOut ? "Signing out..." : "Logout"}
                  </button>
                ) : (
                  <a href={appPath("/brain")} className="bb-action bb-action--primary inline-flex px-3.5 py-2 text-xs font-semibold">
                    Open BerryBrain
                  </a>
                )}
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="bb-action inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold"
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" className="size-4" aria-hidden="true">
                    <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2c-3.2.7-3.88-1.54-3.88-1.54-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
                  </svg>
                  GitHub
                </a>
              </div>
            </div>
          </header>
          {children}
          <Footer onOpenModal={openModal} />
          <LegalModal open={modal} onClose={closeModal} />
        </main>
      </LegalModalContext.Provider>
    </PublicAccessContext.Provider>
  );
}

export function LandingPage() {
  return (
    <PublicShell>
      <LandingContent />
    </PublicShell>
  );
}

const DocsIcon = ({ className = "size-5" }: { className?: string }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M7 3.5h7l4 4V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V5A1.5 1.5 0 0 1 7.5 3.5Z" />
    <path d="M14 3.5V8h4" />
    <path d="M9 12h6M9 15h6M9 18h4" />
  </svg>
);

type CapabilityStatus = "Implemented" | "Conditional" | "Not native";

function CapabilityMark({ value }: { value: CapabilityStatus }) {
  const cls =
    value === "Implemented"
      ? "bg-accent text-white"
      : value === "Conditional"
        ? "bg-surface text-foreground border border-border"
        : "bg-surface text-muted";

  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${cls}`}
      aria-label={value}
    >
      {value}
    </span>
  );
}

const INTEGRATION_TABS = [
  {
    id: "any-rag",
    label: "Use in Any RAG",
    code: `def on_source_edit(db, doc_id: str, text: str, new_hash: str):
    db.cancel_inflight_jobs(doc_id, except_hash=new_hash)
    for aid in db.detach_provenance(doc_id, keep_hash=new_hash):
        db.purge(aid) if db.sources(aid) == 0 else db.recompute(aid)

    for candidate in extract_candidates(text):
        if not db.feedback_ledger_blocks(candidate, doc_id):
            if validate_ontology_and_judge(candidate):
                db.admit(candidate, doc_id, new_hash)

def retrieve(query: str, multi_hop: bool = True):
    if not multi_hop:
        return hybrid_rrf(query, top_k=10)
    pool = union(bm25(query), dense(query), graph_links(query))
    return cross_encoder_rerank("MiniLM-L-6-v2", query, pool)`,
  },
  {
    id: "python",
    label: "Python SDK",
    code: `from examples.berrybrain_client import BerryBrainClient

bb = BerryBrainClient("http://127.0.0.1:8000", TOKEN)
note = bb.create_note("ADR-07", "# ADR-07\\nRebuildable state.")
bb.wait_until_ready(note["path"], timeout_seconds=60)

ans = bb.ask("Why separate notes from derived graphs?")
if ans["status"] == "answered":
    print(ans["answer"], ans["confidence"])
    bb.inference_feedback(ans["inferenceId"], action="upvoted")`,
  },
  {
    id: "node",
    label: "Node / TS",
    code: `import { BerryBrainClient } from "./berrybrain_client.mjs";

const bb = new BerryBrainClient(
  process.env.BERRYBRAIN_URL,
  process.env.BERRYBRAIN_TOKEN,
);

const skills = await bb.matchSkills("Write provenance RFC");
const hits = await bb.search("provenance repair", { limit: 5 });
const jsonLd = await bb.exportOntology({ format: "json-ld" });`,
  },
  {
    id: "rest",
    label: "REST v1",
    code: `curl -sS http://127.0.0.1:8000/api/v1/openapi.json | jq '.info'

curl -sS -X PUT http://127.0.0.1:8000/api/v1/notes/inbox/adr-07.md \\
  -H "Authorization: Bearer $BERRYBRAIN_SERVICE_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"content":"# ADR-07","base_content_hash":"<sha256>"}'`,
  },
  {
    id: "docker",
    label: "Docker",
    code: `git clone https://github.com/imsouza/berrybrain
cd berrybrain && cp .env.example .env
docker compose up -d

# Open http://localhost:3000 -> Auto Config (Ollama or Cloud)`,
  },
] as const;

function ArchitectureIntegrationWorkbench() {
  const [activeTab, setActiveTab] = useState<(typeof INTEGRATION_TABS)[number]["id"]>("any-rag");
  const [copied, setCopied] = useState(false);
  const current = INTEGRATION_TABS.find((tab) => tab.id === activeTab) ?? INTEGRATION_TABS[0];

  return (
    <div className="bb-card overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3 md:px-5">
        <div role="tablist" aria-label="BerryBrain integration modes" className="flex flex-wrap gap-1.5">
          {INTEGRATION_TABS.map((tab) => {
            const selected = tab.id === current.id;
            return (
              <button
                key={tab.id}
                id={`bb-int-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`bb-int-panel-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  selected ? "bg-accent text-white" : "text-muted hover:bg-panel hover:text-foreground"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(current.code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }}
          className="bb-action inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
          aria-label="Copy integration code"
        >
          {copied ? <Check className="size-3.5 text-foreground" /> : <Copy className="size-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div
        id={`bb-int-panel-${current.id}`}
        role="tabpanel"
        aria-labelledby={`bb-int-tab-${current.id}`}
        className="bg-panel p-5 md:p-6"
      >
        <pre
          tabIndex={0}
          aria-label={`${current.label} code example`}
          className="overflow-x-auto rounded font-mono text-[12.5px] leading-6 text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:text-[13px] md:leading-7"
        >
          <code>{current.code}</code>
        </pre>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border bg-surface/60 px-5 py-3 text-xs text-muted">
        <code className="font-mono text-foreground">model_weights_updated=false</code>
        <div className="flex flex-wrap items-center gap-5 font-semibold">
          <a href={appPath("/docs#rag-blueprint")} className="text-foreground underline-offset-4 hover:underline">
            RAG guide →
          </a>
          <a href={appPath("/docs#api-integration")} className="text-foreground underline-offset-4 hover:underline">
            API docs →
          </a>
          <a href={appPath("/api/v1/docs")} className="text-foreground underline-offset-4 hover:underline">
            Swagger UI →
          </a>
        </div>
      </div>
    </div>
  );
}

const LANDING_SECTIONS = [
  { id: "product", num: "01", label: "Product" },
  { id: "workflow", num: "02", label: "Lifecycle" },
  { id: "architecture", num: "03", label: "Architecture" },
  { id: "reliability", num: "04", label: "Reliability" },
  { id: "comparison", num: "05", label: "Comparison" },
] as const;

const HERO_TRACE_STATES = {
  clean: {
    badge: "Active Vault · 3 notes linked",
    noteFile: "vault/adr-04-cache-policy.md",
    noteStatus: "sha256:9f41 · in sync",
    steps: [
      {
        num: "01",
        title: "Source file on disk",
        detail: "Edited by owner · read-only for background workers",
        tone: "ok" as const,
      },
      {
        num: "02",
        title: "Ontology & Judge check",
        detail: "3 concepts and 2 typed edges admitted under domain rules",
        tone: "ok" as const,
      },
      {
        num: "03",
        title: "Multi-note insight (2 sources)",
        detail: "Cache TTL Tradeoffs · backed by ADR-04 + ADR-02",
        tone: "ok" as const,
      },
      {
        num: "04",
        title: "Cited Ask response",
        detail: "Returns answer with direct file links · 0 ungrounded claims",
        tone: "ok" as const,
      },
    ],
  },
  edited: {
    badge: "Source Edited · Scoped repair run",
    noteFile: "vault/adr-04-cache-policy.md",
    noteStatus: "sha256:c81e · revised",
    steps: [
      {
        num: "01",
        title: "New file revision detected",
        detail: "Stale in-flight jobs canceled · prior hash provenance detached",
        tone: "accent" as const,
      },
      {
        num: "02",
        title: "Single-source links pruned",
        detail: "2 outdated edges removed · shared ADR-02 concepts intact",
        tone: "ok" as const,
      },
      {
        num: "03",
        title: "Cross-note invariant enforced",
        detail: "Cache TTL insight held pending until a 2nd note confirms it",
        tone: "accent" as const,
      },
      {
        num: "04",
        title: "Search index stays clean",
        detail: "0.00 broken derivations in top-10 retrieval · 100% valid graph",
        tone: "ok" as const,
      },
    ],
  },
} as const;

const PRODUCT_CAPABILITIES = [
  {
    title: "Local Markdown vaults",
    body: "Files stay on disk with stable identities. Background workers never overwrite your notes.",
  },
  {
    title: "Typed semantic graph",
    body: "Nodes and links pass SKOS, PROV-O, OWL, and SHACL validation before indexing.",
  },
  {
    title: "1,576 Markdown Skills",
    body: "Reference @note, @folder, or @node in Ask and review diffs before saving.",
  },
  {
    title: "Honest evidence signals",
    body: "Support counts live strictly on derived graph items, never faked on raw source files.",
  },
  {
    title: "Persistent feedback",
    body: "Rejections write to a scoped policy ledger instead of fine-tuning weights or resetting.",
  },
  {
    title: "Ollama or Cloud APIs",
    body: "One-click Auto Config verifies local and remote models, exposed via REST API v1.",
  },
] as const;

const LIFECYCLE_STAGES = [
  {
    num: "01",
    step: "Capture",
    summary: "Write Markdown notes or attach PDFs, images, and audio with original files untouched.",
    context: "Keyed by stable ID + SHA-256 content hash",
  },
  {
    num: "02",
    step: "Reconcile",
    summary: "Track revisions by content hash and cancel stale in-flight extraction jobs.",
    context: "Detaches outdated provenance without full rebuilds",
  },
  {
    num: "03",
    step: "Validate",
    summary: "Filter candidates through ontology rules, feedback policies, and Judge checks.",
    context: "Low-support items stay isolated in quarantine",
  },
  {
    num: "04",
    step: "Retrieve",
    summary: "Serve direct lookups via Hybrid-RRF and reserve cross-encoder reranking for multi-hop.",
    context: "~0.62 s local lookup · +2.6 to +7.0 pts R@10",
  },
  {
    num: "05",
    step: "Adapt",
    summary: "Record confirmations and rejections in a scoped ledger so mistakes never return.",
    context: "Reversible policies · model_weights_updated=false",
  },
] as const;

const ARCHITECTURE_STACK = [
  {
    num: "01",
    title: "Canonical Sources",
    body: "Markdown vaults on disk, PDFs, OCR images, and audio keyed by content hash.",
  },
  {
    num: "02",
    title: "API & Async Worker",
    body: "Leased idempotent background jobs with isolated Local Ollama or Cloud routing.",
  },
  {
    num: "03",
    title: "Ontology & Judge Gate",
    body: "Typed admission checks, quarantine, and scoped provenance cleanup on edits.",
  },
  {
    num: "04",
    title: "Two-Tier Retrieval",
    body: "Fast Hybrid-RRF plus local ONNX cross-encoder reranking and 1,576 Agent Skills.",
  },
] as const;

const RELIABILITY_PILLARS = [
  {
    num: "01",
    title: "Lifecycle-safe vault",
    body: "Edits detach stale provenance, moves preserve IDs, and deletions prune single-source claims.",
  },
  {
    num: "02",
    title: "Ontology & Judge gate",
    body: "Candidates pass domain rules and Judge rubrics before entering graph search.",
  },
  {
    num: "03",
    title: "Grounded Ask",
    body: "Answers cite accepted evidence with clear retry actions if an AI provider fails.",
  },
  {
    num: "04",
    title: "Reversible adaptation",
    body: "Feedback updates scoped policies immediately without touching model weights.",
  },
] as const;

function LandingContent() {
  const { state: accessState } = usePublicAccess();
  const primaryPath = accessState === "setup" ? "/setup" : "/brain";
  const primaryLabel = accessState === "setup" ? "Set up BerryBrain" : "Open BerryBrain";

  const [heroTraceMode, setHeroTraceMode] = useState<"clean" | "edited">("clean");
  const [activeSection, setActiveSection] = useState<(typeof LANDING_SECTIONS)[number]["id"]>("product");

  const trace = HERO_TRACE_STATES[heroTraceMode];

  useEffect(() => {
    const sectionObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const id = entry.target.id as (typeof LANDING_SECTIONS)[number]["id"];
            if (LANDING_SECTIONS.some((s) => s.id === id)) {
              setActiveSection(id);
            }
          }
        });
      },
      { rootMargin: "-25% 0px -55% 0px", threshold: 0 },
    );
    LANDING_SECTIONS.forEach((s) => {
      const el = document.getElementById(s.id);
      if (el) sectionObserver.observe(el);
    });

    return () => {
      sectionObserver.disconnect();
    };
  }, []);

  const comparisonColumns = [
    { label: "BerryBrain", note: "Self-hosted cognitive layer" },
    { label: "Obsidian", note: "Local Markdown app" },
    { label: "Notion", note: "Cloud workspace" },
    { label: "Plain folders", note: "Raw files" },
  ];

  const comparisonRows = [
    ["Local Markdown is the live source", "Implemented", "Implemented", "Not native", "Implemented"],
    ["Self-hosted web workspace & graph", "Implemented", "Not native", "Not native", "Not native"],
    ["Ontology-validated graph assertions", "Implemented", "Not native", "Not native", "Not native"],
    ["Evidence and provenance per relationship", "Implemented", "Not native", "Not native", "Not native"],
    ["Grounded workspace AI search", "Implemented", "Not native", "Conditional", "Not native"],
    ["Feedback-guided graph adaptation", "Implemented", "Not native", "Not native", "Not native"],
  ];

  return (
    <>
      {/* HERO: Clean Full-Viewport Split */}
      <section
        id="overview"
        className="bb-viewport-section bb-landing-hero scroll-mt-20 border-b border-border/80 bg-background"
      >
        <div className="mx-auto w-full max-w-7xl px-5 md:px-8">
          <div className="grid items-center gap-12 lg:grid-cols-12">
            {/* Left Column */}
            <div className="lg:col-span-6">
              <p className="font-mono text-xs text-muted">
                v{APP_VERSION} · Self-hosted App &amp; RAG Architecture
              </p>

              <h1 className="mt-3 text-4xl font-semibold leading-[1.04] tracking-tight sm:text-5xl xl:text-6xl">
                BerryBrain
              </h1>
              <p className="mt-4 max-w-xl text-xl font-medium leading-snug text-foreground sm:text-2xl">
                Turn the Markdown you own into an explainable knowledge system.
              </p>
              <p className="mt-3 max-w-lg text-sm leading-6 text-muted sm:text-base">
                Run the self-hosted workspace for your notes, or apply the same provenance lifecycle and retrieval
                rules inside your own RAG pipeline.
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <a
                  href={appPath(primaryPath)}
                  className="bb-action bb-action--primary inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold"
                >
                  {primaryLabel}
                  <ArrowRight className="size-4" />
                </a>
                <a
                  href={appPath("/docs")}
                  className="bb-action inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-foreground"
                >
                  <BookOpen className="size-4 text-muted" />
                  Documentation
                </a>
                <a
                  href="#integrate"
                  className="px-2 py-2 text-sm font-medium text-foreground underline decoration-accent underline-offset-4 hover:text-muted"
                >
                  Integrate in your RAG ↓
                </a>
              </div>

              <div className="mt-10 grid gap-6 border-t border-border pt-6 sm:grid-cols-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">Workspace App</h2>
                  <p className="mt-1.5 text-xs leading-5 text-muted">
                    Markdown vaults on disk, PDF/OCR ingestion, ontology graph, and local or cloud AI.
                  </p>
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground">RAG Architecture</h2>
                  <p className="mt-1.5 text-xs leading-5 text-muted">
                    Scoped provenance repair, Judge admission checks, and two-tier retrieval over Python, TS, or REST.
                  </p>
                </div>
              </div>
            </div>

            {/* Right Column: Single Interactive Trace Card */}
            <div className="lg:col-span-6">
              <div className="bb-card overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-5 py-3.5">
                  <div>
                    <div className="font-mono text-[11px] uppercase text-muted">Live Architecture Trace</div>
                    <div className="text-sm font-semibold text-foreground">{trace.badge}</div>
                  </div>
                  <div className="flex items-center gap-1 rounded-lg border border-border bg-panel p-1">
                    <button
                      type="button"
                      onClick={() => setHeroTraceMode("clean")}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                        heroTraceMode === "clean" ? "bg-accent text-white" : "text-muted hover:text-foreground"
                      }`}
                    >
                      Current state
                    </button>
                    <button
                      type="button"
                      onClick={() => setHeroTraceMode("edited")}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                        heroTraceMode === "edited" ? "bg-accent text-white" : "text-muted hover:text-foreground"
                      }`}
                    >
                      Simulate edit
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-panel px-5 py-2.5 font-mono text-xs text-muted">
                  <span className="truncate font-semibold text-foreground">{trace.noteFile}</span>
                  <span className="shrink-0">{trace.noteStatus}</span>
                </div>

                <div className="p-5 sm:p-6">
                  <ol className="relative space-y-4 pl-6">
                    <span aria-hidden="true" className="bb-timeline-spine absolute bottom-2 left-2 top-2 w-0.5" />
                    {trace.steps.map((step) => (
                      <li key={step.num} className="relative">
                        <span
                          aria-hidden="true"
                          className={`absolute -left-[21px] top-1.5 size-2.5 rounded-full border-2 border-panel ${
                            step.tone === "accent" ? "bg-accent" : "bg-success"
                          }`}
                        />
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-sm font-semibold text-foreground">{step.title}</span>
                          <span className="font-mono text-[11px] text-muted">{step.num}</span>
                        </div>
                        <p className="mt-0.5 text-xs leading-5 text-muted">{step.detail}</p>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* VERTICAL SCROLL TIMELINE (01 -> 05) */}
      <div className="relative mx-auto w-full max-w-7xl px-5 md:px-8">
        <div
          aria-hidden="true"
          className="bb-timeline-spine absolute bottom-14 left-[43px] top-14 hidden w-0.5 lg:block"
        />

        {/* 01 · PRODUCT */}
        <section id="product" className="bb-viewport-section scroll-mt-24 border-b border-border/70 lg:pl-12">
          <div className="relative max-w-2xl">
            <span
              aria-hidden="true"
              className={`hidden lg:grid absolute -left-[50px] top-1 size-7 place-items-center rounded-full border font-mono text-xs font-semibold ${
                activeSection === "product" ? "border-accent bg-accent text-white" : "border-border bg-panel text-foreground"
              }`}
            >
              01
            </span>
            <p className="font-mono text-xs uppercase text-muted">01 · What changes</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
              Knowledge that can explain how it got there.
            </h2>
            <p className="mt-3 text-sm leading-7 text-muted md:text-base">
              Canonical files, extracted candidates, validated graph edges, and human corrections stay in separate
              layers.
            </p>
          </div>

          <div className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {PRODUCT_CAPABILITIES.map((item) => (
              <article key={item.title} className="border-t border-border pt-5">
                <h3 className="text-base font-semibold text-foreground">{item.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{item.body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* 02 · LIFECYCLE */}
        <section id="workflow" className="bb-viewport-section scroll-mt-24 border-b border-border/70 lg:pl-12">
          <div className="relative max-w-2xl">
            <span
              aria-hidden="true"
              className={`hidden lg:grid absolute -left-[50px] top-1 size-7 place-items-center rounded-full border font-mono text-xs font-semibold ${
                activeSection === "workflow" ? "border-accent bg-accent text-white" : "border-border bg-panel text-foreground"
              }`}
            >
              02
            </span>
            <p className="font-mono text-xs uppercase text-muted">02 · Lifecycle</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
              From source change to scoped knowledge repair.
            </h2>
            <p className="mt-3 text-sm leading-7 text-muted md:text-base">
              Every edit, move, deletion, or review follows five ordered steps so stale links repair locally.
            </p>
          </div>

          <ol className="mt-10 border-t border-border">
            {LIFECYCLE_STAGES.map((stage) => (
              <li
                key={stage.num}
                className="grid gap-3 border-b border-border/80 py-5 md:grid-cols-12 md:items-baseline md:gap-6"
              >
                <div className="flex items-baseline gap-3 md:col-span-3">
                  <span className="font-mono text-xs text-muted">{stage.num}</span>
                  <h3 className="text-base font-semibold text-foreground">{stage.step}</h3>
                </div>
                <p className="text-sm leading-6 text-foreground md:col-span-5">{stage.summary}</p>
                <p className="font-mono text-xs text-muted md:col-span-4 md:text-right">{stage.context}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* 03 · ARCHITECTURE & CODE */}
        <section id="architecture" className="bb-viewport-section scroll-mt-24 border-b border-border/70 lg:pl-12">
          <div className="relative grid items-start gap-10 lg:grid-cols-12">
            <span
              aria-hidden="true"
              className={`hidden lg:grid absolute -left-[50px] top-1 size-7 place-items-center rounded-full border font-mono text-xs font-semibold ${
                activeSection === "architecture"
                  ? "border-accent bg-accent text-white"
                  : "border-border bg-panel text-foreground"
              }`}
            >
              03
            </span>

            <div className="lg:col-span-5">
              <p className="font-mono text-xs uppercase text-muted">03 · Architecture &amp; Integration</p>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
                Separate sources, inference, policy, and presentation.
              </h2>
              <p className="mt-3 text-sm leading-7 text-muted md:text-base">
                Clear module boundaries keep source files untouched and let any RAG pipeline adopt the same rules.
              </p>

              <ol className="mt-8 border-t border-border">
                {ARCHITECTURE_STACK.map((layer) => (
                  <li key={layer.num} className="border-b border-border/80 py-4">
                    <div className="flex items-baseline gap-2.5">
                      <span className="font-mono text-xs text-muted">{layer.num}</span>
                      <h3 className="text-sm font-semibold text-foreground">{layer.title}</h3>
                    </div>
                    <p className="mt-1 pl-7 text-xs leading-5 text-muted">{layer.body}</p>
                  </li>
                ))}
              </ol>
            </div>

            <div id="integrate" className="scroll-mt-24 lg:col-span-7">
              <ArchitectureIntegrationWorkbench />
            </div>
          </div>
        </section>

        {/* 04 · RELIABILITY */}
        <section id="reliability" className="bb-viewport-section scroll-mt-24 border-b border-border/70 lg:pl-12">
          <div className="relative flex flex-wrap items-end justify-between gap-6">
            <span
              aria-hidden="true"
              className={`hidden lg:grid absolute -left-[50px] top-1 size-7 place-items-center rounded-full border font-mono text-xs font-semibold ${
                activeSection === "reliability"
                  ? "border-accent bg-accent text-white"
                  : "border-border bg-panel text-foreground"
              }`}
            >
              04
            </span>
            <div className="max-w-2xl">
              <p className="font-mono text-xs uppercase text-muted">04 · Trust and recovery</p>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
                Automation with evidence, limits, and a visible state.
              </h2>
              <p className="mt-3 text-sm leading-7 text-muted md:text-base">
                Provider failures return explicit retry actions instead of silent guesses, and AI output never replaces
                your files.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-sm font-medium">
              <a
                href={appPath("/docs")}
                className="text-foreground underline decoration-accent underline-offset-4 hover:text-muted"
              >
                Technical docs →
              </a>
              <a href={appPath("/docs#rag-blueprint")} className="text-muted hover:text-foreground">
                RAG guide →
              </a>
            </div>
          </div>

          <div className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
            {RELIABILITY_PILLARS.map((item) => (
              <article key={item.title} className="border-t border-border pt-5">
                <span className="font-mono text-xs text-muted">{item.num}</span>
                <h3 className="mt-2 text-base font-semibold text-foreground">{item.title}</h3>
                <p className="mt-2 text-sm leading-6 text-muted">{item.body}</p>
              </article>
            ))}
          </div>
        </section>

        {/* 05 · COMPARISON & FINAL CTA */}
        <section id="comparison" className="bb-viewport-section scroll-mt-24 lg:pl-12">
          <div className="relative max-w-2xl">
            <span
              aria-hidden="true"
              className={`hidden lg:grid absolute -left-[50px] top-1 size-7 place-items-center rounded-full border font-mono text-xs font-semibold ${
                activeSection === "comparison"
                  ? "border-accent bg-accent text-white"
                  : "border-border bg-panel text-foreground"
              }`}
            >
              05
            </span>
            <p className="font-mono text-xs uppercase text-muted">05 · Operating model</p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
              Compare defaults, not plugin potential.
            </h2>
          </div>

          <div
            tabIndex={0}
            role="region"
            aria-label="Operating model comparison"
            className="bb-card mt-8 overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            <div className="min-w-[780px]">
              <div className="grid grid-cols-[1.5fr_repeat(4,minmax(0,1fr))] border-b border-border bg-surface text-xs font-semibold uppercase text-muted">
                <div className="px-5 py-3">Capability</div>
                {comparisonColumns.map((column) => (
                  <div key={column.label} className="border-l border-border px-4 py-3">
                    <div className="text-foreground">{column.label}</div>
                    <div className="mt-0.5 normal-case text-muted">{column.note}</div>
                  </div>
                ))}
              </div>
              {comparisonRows.map(([capability, berrybrain, obsidian, notion, folders]) => (
                <div
                  key={String(capability)}
                  className="grid grid-cols-[1.5fr_repeat(4,minmax(0,1fr))] border-b border-border last:border-b-0"
                >
                  <div className="px-5 py-3 text-sm font-medium text-foreground">{capability}</div>
                  {[berrybrain, obsidian, notion, folders].map((value, index) => (
                    <div key={index} className="flex items-center border-l border-border px-4 py-3">
                      <CapabilityMark value={value as CapabilityStatus} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>

          <p className="mt-4 text-xs leading-6 text-muted">
            First-party behavior reviewed August 18, 2026; community plugins excluded. Sources:{" "}
            <a
              className="underline underline-offset-2 hover:text-foreground"
              href="https://obsidian.md/help/teams/sync"
              target="_blank"
              rel="noreferrer"
            >
              Obsidian Sync
            </a>
            ,{" "}
            <a
              className="underline underline-offset-2 hover:text-foreground"
              href="https://www.notion.com/help/enterprise-search"
              target="_blank"
              rel="noreferrer"
            >
              Notion Enterprise Search
            </a>
            , and{" "}
            <a
              className="underline underline-offset-2 hover:text-foreground"
              href="https://www.notion.com/help/export-your-content"
              target="_blank"
              rel="noreferrer"
            >
              Notion export
            </a>
            .
          </p>

          <div className="mt-12 flex flex-col gap-6 border-t border-border pt-10 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
                {accessState === "setup"
                  ? "Create the owner account, then connect your AI provider."
                  : "Continue from the current state of your knowledge."}
              </h2>
              <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
                {accessState === "setup"
                  ? "First launch creates a local owner account and validates a Local Ollama or Cloud endpoint."
                  : "Open BerryBrain for your own Markdown vaults or check the docs to wire the rules into any RAG."}
              </p>
            </div>
            <div className="flex shrink-0 flex-col gap-3 sm:flex-row">
              <a
                href={appPath(primaryPath)}
                className="bb-action bb-action--primary inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold"
              >
                {primaryLabel}
                <ArrowRight className="size-4" />
              </a>
              <a
                href={appPath("/docs")}
                className="bb-action inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-foreground"
              >
                <DocsIcon className="size-4" /> Read docs
              </a>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

function safeNext(): string {
  const n = new URLSearchParams(window.location.search).get("next");
  return appPath(n && n.startsWith("/") && !n.startsWith("//") ? appRoute(n) : "/brain");
}

function validEmail(value: string): boolean {
  const e = value.trim().toLowerCase();
  if (e.length < 3 || e.length > 255) return false;
  const at = e.lastIndexOf("@");
  if (at < 1 || at === e.length - 1) return false;
  return e.slice(at + 1).includes(".");
}

function passwordErrors(p: string): string[] {
  const errs: string[] = [];
  if (p.length < 12) errs.push("Use at least 12 characters.");
  if (p.toLowerCase() === p || p.toUpperCase() === p) errs.push("Mix uppercase and lowercase letters.");
  if (!/\d/.test(p)) errs.push("Include at least one number.");
  return errs;
}

type AuthApiResponse = {
  challengeId?: string;
  detail?: string;
  email?: string;
  status?: string;
};

async function readAuthApiResponse(response: Response): Promise<AuthApiResponse> {
  const body = await response.text();
  const contentType = response.headers.get("content-type") || "";
  if (!body.trim() || !contentType.toLowerCase().includes("application/json")) {
    if (response.status >= 500) {
      throw new Error("BerryBrain is temporarily unavailable. Retry in a moment.");
    }
    throw new Error(`BerryBrain returned an invalid response (${response.status}).`);
  }
  try {
    return JSON.parse(body) as AuthApiResponse;
  } catch {
    throw new Error("BerryBrain returned an invalid response. Retry in a moment.");
  }
}

export function AuthPage() {
  const isSignup = false;
  const apiUrl = getApiUrl();
  const [view, setView] = useState<"auth" | "forgot-request" | "forgot-confirm">("auth");
  const [email, setEmail] = useState(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("email") || "";
  });
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [keepSignedIn, setKeepSignedIn] = useState(true);
  const [otp, setOtp] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [awaitingCode, setAwaitingCode] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setStatus("");
    try {
      const endpoint = "/api/v1/auth/login";
      const response = await fetch(`${apiUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, password, remember_me: keepSignedIn }),
      });
      const data = await readAuthApiResponse(response);
      if (!response.ok) throw new Error(data.detail || "Authentication failed");
      if (data.status === "authenticated") {
        window.location.href = safeNext();
        return;
      }
      if (data.challengeId) setChallengeId(data.challengeId);
      if (data.email) setEmail(data.email);
      if (data.status === "verification_required" || data.status === "2fa_required" || data.challengeId) {
        setAwaitingCode(true);
      }
      setStatus(data.status || "Check your email for the next step.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode() {
    setBusy(true);
    setStatus("");
    try {
      const endpoint = "/api/v1/auth/verify-2fa";
      const response = await fetch(`${apiUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, code: otp, challenge_id: challengeId, remember_me: keepSignedIn }),
      });
      const data = await readAuthApiResponse(response);
      if (!response.ok) throw new Error(data.detail || "Invalid code");
      if (!isSignup && !keepSignedIn) {
        sessionStorage.setItem("bb_session_mode", "session-only");
      }
      window.location.href = safeNext();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Invalid code");
    } finally {
      setBusy(false);
    }
  }

  async function requestReset() {
    setBusy(true);
    setStatus("");
    try {
      if (!validEmail(email)) throw new Error("Enter a valid email address.");
      const normalized = email.trim().toLowerCase();
      const response = await fetch(`${apiUrl}/api/v1/auth/password-reset/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: normalized }),
      });
      const data = await readAuthApiResponse(response);
      if (!response.ok) throw new Error(data.detail || "Could not start account recovery.");
      setView("forgot-confirm");
      setStatus("If the account exists, a recovery code was sent to that email.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not start account recovery.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmReset() {
    setBusy(true);
    setStatus("");
    try {
      const normalized = email.trim().toLowerCase();
      if (!validEmail(normalized)) throw new Error("Enter a valid email address.");
      const perrs = passwordErrors(newPassword);
      if (perrs.length) throw new Error(perrs[0]);
      if (newPassword !== confirmPassword) throw new Error("The new passwords do not match.");
      if (!/^\d{6,12}$/.test(otp)) throw new Error("Enter the 6–12 digit code from your email.");
      const response = await fetch(`${apiUrl}/api/v1/auth/password-reset/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: normalized, code: otp, password: newPassword }),
      });
      const data = await readAuthApiResponse(response);
      if (!response.ok) throw new Error(data.detail || "Could not reset password.");
      window.location.href = appPath("/login?reset=1");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not reset password.");
    } finally {
      setBusy(false);
    }
  }

  const leftTitle =
    view === "auth"
      ? isSignup
        ? "Public signup is disabled."
        : "Sign in to this local instance."
      : "Recover your account";

  return (
    <PublicShell>
      <section className="mx-auto grid w-full max-w-5xl gap-8 px-5 py-12 md:grid-cols-[0.9fr_1fr] md:px-6 md:py-16">
        <div className="pt-4">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">
            {isSignup ? "Setup" : "Welcome back"}
          </p>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight">{leftTitle}</h1>
          <p className="mt-4 text-sm leading-6 text-muted">
            BerryBrain uses one local owner account, secure cookies, CSRF protection, rate limits, lockout, and audit
            events.
          </p>
        </div>
        <form className="bb-card bb-card--elevated p-6" onSubmit={(event) => event.preventDefault()}>
          {view === "auth" && (
            <>
              <label htmlFor="owner-identifier" className="block text-xs font-medium text-muted">
                Username or owner email
              </label>
              <input
                id="owner-identifier"
                required
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                placeholder="admin"
                type="text"
              />
              {isSignup && (
                <>
                  <label className="mt-4 block text-xs font-medium text-muted">Display name</label>
                  <input
                    autoComplete="name"
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                    placeholder="Your name"
                  />
                </>
              )}
              <label htmlFor="owner-password" className="mt-4 block text-xs font-medium text-muted">
                Password
              </label>
              <input
                id="owner-password"
                required
                minLength={12}
                autoComplete={isSignup ? "new-password" : "current-password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                placeholder="At least 12 characters"
                type="password"
              />
              <p className="mt-2 text-[11px] leading-5 text-muted">
                Use at least 12 characters with mixed letter case and a number.
              </p>
              {!isSignup && (
                <label className="mt-4 flex items-center gap-2 text-xs text-muted">
                  <input
                    checked={keepSignedIn}
                    onChange={(event) => setKeepSignedIn(event.target.checked)}
                    type="checkbox"
                    className="size-4 accent-[var(--color-accent)]"
                  />
                  Keep me signed in on this device
                </label>
              )}
              <button
                disabled={busy || !email.trim() || !password.trim()}
                type="button"
                onClick={submit}
                className="bb-action mt-6 w-full px-4 py-2 text-sm font-medium"
              >
                {busy ? "Working..." : isSignup ? "Go to setup" : "Continue"}
              </button>
              {awaitingCode && (
                <div className="mt-5 rounded-md border border-border bg-surface p-3">
                  <label className="block text-xs font-medium text-muted">Email security code</label>
                  <input
                    value={otp}
                    onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 12))}
                    className="mt-2 w-full rounded-md border border-border bg-panel px-3 py-2 text-sm outline-none focus:border-accent"
                    placeholder="000000"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                  />
                  <button
                    disabled={busy || !otp}
                    type="button"
                    onClick={verifyCode}
                    className="bb-action mt-3 w-full px-4 py-2 text-sm"
                  >
                    Verify code
                  </button>
                </div>
              )}
            </>
          )}

          {view === "forgot-request" && (
            <>
              <label className="block text-xs font-medium text-muted">Account email</label>
              <input
                required
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                placeholder="you@example.com"
                type="email"
              />
              <p className="mt-2 text-[11px] leading-5 text-muted">
                We will send a recovery code to this address if it matches an account.
              </p>
              <button
                disabled={busy || !email.trim()}
                type="button"
                onClick={requestReset}
                className="bb-action mt-6 w-full px-4 py-2 text-sm font-medium"
              >
                {busy ? "Working..." : "Send recovery code"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStatus("");
                  setView("auth");
                }}
                className="bb-action mt-3 w-full px-4 py-2 text-sm"
              >
                Back to login
              </button>
            </>
          )}

          {view === "forgot-confirm" && (
            <>
              <label className="block text-xs font-medium text-muted">Account email</label>
              <input
                required
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                placeholder="you@example.com"
                type="email"
              />
              <label className="mt-4 block text-xs font-medium text-muted">Recovery code</label>
              <input
                value={otp}
                onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 12))}
                className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                placeholder="000000"
                inputMode="numeric"
                autoComplete="one-time-code"
              />
              <label className="mt-4 block text-xs font-medium text-muted">New password</label>
              <input
                required
                minLength={12}
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                placeholder="At least 12 characters"
                type="password"
              />
              <label className="mt-4 block text-xs font-medium text-muted">Confirm new password</label>
              <input
                required
                minLength={12}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                className="mt-2 w-full rounded-md border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
                placeholder="Repeat the password"
                type="password"
              />
              <p className="mt-2 text-[11px] leading-5 text-muted">
                Use at least 12 characters with mixed letter case and a number.
              </p>
              <button
                disabled={busy || !email.trim() || !otp || !newPassword.trim() || !confirmPassword.trim()}
                type="button"
                onClick={confirmReset}
                className="bb-action mt-6 w-full px-4 py-2 text-sm font-medium"
              >
                {busy ? "Working..." : "Reset password"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setStatus("");
                  setView("auth");
                }}
                className="bb-action mt-3 w-full px-4 py-2 text-sm"
              >
                Back to login
              </button>
            </>
          )}

          {status && <p className="mt-4 rounded-md bg-surface px-3 py-2 text-xs leading-5 text-muted">{status}</p>}
          <p className="mt-4 text-xs leading-5 text-muted">
            First run uses local setup. Password recovery is handled by the local owner or recovery tooling.
          </p>
        </form>
      </section>
    </PublicShell>
  );
}

export function LegalPage({
  title,
  children,
}: Readonly<{
  title: string;
  children: React.ReactNode;
}>) {
  return (
    <PublicShell>
      <section className="mx-auto w-full max-w-3xl px-6 py-12">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        <div className="mt-6 space-y-5 text-sm leading-7 text-muted">{children}</div>
      </section>
    </PublicShell>
  );
}

export function AccountSettingsPage() {
  return (
    <PublicShell>
      <section className="mx-auto w-full max-w-5xl px-5 py-12 md:px-6 md:py-16">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted">Account settings</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">Control identity, privacy, and security.</h1>
          <p className="mt-4 text-sm leading-6 text-muted">
            These account controls sit outside the note vault. They define how you sign in, how sessions behave, and how
            external providers may be used.
          </p>
        </div>
        <div className="mt-10 grid gap-4 md:grid-cols-3">
          {[
            ["Account", "Display name, password changes, active sessions, and logout-all."],
            [
              "Privacy",
              "Data export, deletion requests, local-first mode, external provider visibility, and consent history.",
            ],
            ["Security", "Local owner setup, session review, lockout events, and audit history."],
          ].map(([title, body]) => (
            <article key={title} className="bb-card p-5">
              <h2 className="text-sm font-semibold">{title}</h2>
              <p className="mt-3 text-sm leading-6 text-muted">{body}</p>
            </article>
          ))}
        </div>
      </section>
    </PublicShell>
  );
}

function Footer({ onOpenModal }: { onOpenModal: (key: string) => void }) {
  return (
    <footer className="border-t border-border bg-panel/60">
      <div className="mx-auto grid w-full max-w-7xl gap-8 px-5 py-10 md:grid-cols-[1.1fr_2fr] md:px-8">
        <div>
          <Image src={berrylogo} alt="BerryBrain" width={160} height={160} className="rounded-md grayscale" sizes="160px" />
          <p className="mt-4 max-w-sm text-sm leading-6 text-muted">
            Self-hosted knowledge workspace built on the BerryBrain Architecture, keeping Markdown sources inspectable and
            RAG indexes consistent over time.
          </p>
          <p className="mt-4 text-xs text-muted">BerryBrain v{APP_VERSION} · Self-hosted · Non-commercial license</p>
          <a
            href={`mailto:${SUPPORT_EMAIL}`}
            className="mt-2 inline-flex text-xs text-muted underline-offset-4 hover:text-foreground hover:underline"
          >
            {SUPPORT_EMAIL}
          </a>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="GitHub repository"
            className="mt-4 inline-flex size-9 items-center justify-center rounded-md border border-border text-muted transition-colors hover:bg-surface hover:text-foreground"
          >
            <svg viewBox="0 0 24 24" fill="currentColor" className="size-5" aria-hidden="true">
              <path d="M12 .5C5.73.5.5 5.73.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56v-2c-3.2.7-3.88-1.54-3.88-1.54-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z" />
            </svg>
          </a>
        </div>
        <div className="grid gap-6 sm:grid-cols-3">
          {footerGroups.map((group) => (
            <div key={group.title}>
              <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">{group.title}</h3>
              <ul className="mt-3 space-y-2">
                {group.links.map(([label, href]) => (
                  <li key={href}>
                    {href.startsWith("legal:") ? (
                      <button onClick={() => onOpenModal(href.slice(6))} className="text-sm text-muted hover:text-foreground">
                        {label}
                      </button>
                    ) : href.startsWith("http") ? (
                      <a href={href} target="_blank" rel="noreferrer" className="text-sm text-muted hover:text-foreground">
                        {label}
                      </a>
                    ) : (
                      <a href={appPath(href)} className="text-sm text-muted hover:text-foreground">
                        {label}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </footer>
  );
}
