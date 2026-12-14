"use client";

import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Cpu,
  ExternalLink,
  GitBranch,
  HelpCircle,
  Layers,
  Search,
  ShieldCheck,
  Sparkles,
  Terminal,
} from "lucide-react";
import { PublicShell } from "@/components/public-site/public-pages";
import { appPath } from "@/contexts/workspace-context";

type DocCategory = "Overview & Architecture" | "Implanting in Any RAG" | "Using the Product" | "Operations & Evidence";
type DocSection = { id: string; title: string; category: DocCategory; summary: string; md: string };

const GITHUB_URL = "https://github.com/imsouza/berrybrain";

const DOC_SECTIONS: DocSection[] = [
  {
    id: "product-vs-architecture",
    title: "Product vs. Architecture",
    category: "Overview & Architecture",
    summary: "Understand the difference between BerryBrain the workspace app and the underlying architecture you can embed in any RAG stack.",
    md: `## BerryBrain: The Application vs. The Architecture

Before diving into setup or code, it helps to separate two parts that share the same name:

1. **The BerryBrain Architecture (Portable RAG Pattern)**  
   A model-agnostic pattern for keeping derived search indexes and graphs aligned with changing source documents. Standard RAG setups often keep stale chunks and triples active after documents change, dump raw extraction noise into search, and forget user corrections on the next rebuild. You can apply these five consistency rules inside **any RAG system**, including LangChain, LlamaIndex, PostgreSQL with \`pgvector\`, Qdrant, Chroma, or custom backends.

2. **BerryBrain (The Self-Hosted Application)**  
   A complete web workspace built on that architecture. You write Markdown notes across physical vaults on disk, attach PDFs, scanned images, or audio/video, and browse an inspectable ontology graph alongside cited Ask answers, **1,576 Markdown Agent Skills**, and **Auto Config** for Ollama or cloud models.

| Dimension | BerryBrain (The Application) | BerryBrain Architecture (In Any RAG) |
| --- | --- | --- |
| What it is | Self-hosted knowledge workspace (Next.js + FastAPI + Worker). | Five lifecycle and retrieval rules plus an optional headless API. |
| Who uses it | Researchers, engineers, students, and technical writers. | Teams building custom RAG pipelines, search indexes, or agent memory. |
| Source of truth | Plain Markdown files in physical vaults on disk. | Any primary store (Markdown, SQL rows, Git, object storage) keyed by stable ID and content hash. |
| How to start | Run \`docker compose up -d\`, finish Auto Config, and open \`/brain\`. | Run as a sidecar over REST API v1, plug in Agent Skills, or implement the rules in your own DB. |`,
  },
  {
    id: "rag-blueprint",
    title: "Implanting in Any RAG System",
    category: "Implanting in Any RAG",
    summary: "Practical guide to applying BerryBrain's five consistency rules inside your own retrieval pipeline, vector store, or agent workflow.",
    md: `## Applying the BerryBrain Architecture in Any RAG System

Most RAG pipelines work cleanly on static snapshots and start drifting once real documents change. Editing or removing a source file leaves outdated passages behind, unvalidated LLM triples add noisy links, and deleting a mistake in a dashboard does not prevent the next indexing run from generating it again.

You can solve those issues in **any RAG system** in three practical ways:

### Option A: Adopt the 5 Core Rules in Your Existing Stack
If you already operate a vector store (\`pgvector\`, Qdrant, Chroma, Milvus, Weaviate) or orchestration layer (LangChain, LlamaIndex, LangGraph, Haystack), you can enforce five rules directly in your data flow:

1. **Keep primary documents separate from rebuildable indexes**  
   Track every user document by a stable ID and SHA-256 content hash, isolated from derived chunks, vectors, entities, edges, and summaries. Automated jobs may propose edits or drafts, but never silently rewrite source text.
2. **Place an ontology and Judge gate before index admission**  
   Check candidate entities and directed edges against allowed node/predicate types (SKOS, PROV-O, OWL, SHACL) and a Judge rubric (deterministic rules, a single model, or a committee). Hold weak or malformed candidates in quarantine outside active retrieval.
3. **Propagate provenance cleanup across dependencies**  
   Store \`(source_id, content_hash)\` provenance on every derived item, and require multi-document insights to cite at least two surviving sources (\`MIN_INSIGHT_SUPPORT_NOTES = 2\`). When a document is updated or deleted:
   - Cancel stale in-flight jobs for previous content hashes;
   - Detach only that document's outdated provenance from shared nodes and edges;
   - Recalculate evidence support across surviving sources;
   - Remove derived nodes and edges left with zero sources, and expire dependent insights.
4. **Store feedback in a scoped policy ledger (\`model_weights_updated=false\`)**  
   Save user confirmations and rejections in an append-only policy table scoped to the artifact identity and note neighborhood. Check that policy during future indexing and retrieval so suppressed errors stay suppressed without altering model weights.
5. **Reserve heavy reranking for multi-hop queries**  
   - **Direct lookups (Tier 1):** Use fast lexical (BM25/FTS5) + dense Reciprocal Rank Fusion (~0.62 s locally).  
   - **Multi-hop synthesis (Tier 2):** Expand the candidate pool across lexical, dense, and explicit link routes, then reorder with a local Cross-Encoder (\`cross-encoder/ms-marco-MiniLM-L-6-v2\`). Use explicit cross-note links (\`[[wikilinks]]\`, title bridges, typed references) when present, and fall back to pool expansion + reranking on unstructured text.

\`\`\`python
# Pattern: Scoped lifecycle cleanup inside an existing Python RAG pipeline
def on_source_document_updated(db, doc_id: str, new_content: str, new_hash: str):
    # 1. Cancel stale jobs and detach only this document's previous provenance
    db.cancel_inflight_jobs(doc_id, except_hash=new_hash)
    affected_nodes = db.detach_source_provenance(doc_id, old_hashes_except=new_hash)

    # 2. Recalculate shared support and remove orphaned nodes or insights
    for node_id in affected_nodes:
        surviving_sources = db.count_surviving_sources(node_id)
        if surviving_sources == 0:
            db.purge_node_and_expire_dependent_insights(node_id)
        else:
            db.recompute_evidence_support(node_id)

    # 3. Validate new candidates before indexing
    for item in extract_candidates(new_content):
        if db.feedback_ledger_blocks(item, scope_doc_id=doc_id):
            db.quarantine(item, reason="suppressed_by_scoped_human_policy")
        elif passes_ontology_and_judge_gate(item):
            db.admit_to_active_rag_index(item, source_id=doc_id, content_hash=new_hash)
\`\`\`

### Option B: Run BerryBrain as a Headless Sidecar (\`REST API v1\`)
If you prefer not to build provenance repair, PDF/OCR/Whisper ingestion, ontology validation, and Cross-Encoder reranking yourself, run BerryBrain's \`api\` + \`worker\` containers next to your backend and call \`/api/v1\` via the zero-dependency Python (\`examples/berrybrain_client.py\`) or Node.js (\`examples/berrybrain_client.mjs\`) clients.

### Option C: Plug In the 1,576 Markdown Agent Skills
Query \`GET /api/v1/ai/skills?query=...&task_type=ask\` (or load \`skills/*.md\` in your own router) to guide complex synthesis workflows while keeping cited sources (\`[Title](bbref:<evidenceId>)\`) authoritative.`,
  },
  {
    id: "api-integration",
    title: "API & external applications",
    category: "Implanting in Any RAG",
    summary: "Complete HTTP contract, ServiceBearer authentication, optimistic concurrency, and SDK examples for connecting external apps to BerryBrain.",
    md: `## API & external applications

BerryBrain is a reusable architecture. The web interface is one client of its
versioned HTTP API; editors, study apps, AI agents, custom RAG pipelines, and trusted automations can
incorporate the same note, graph, retrieval, skill-routing, and asynchronous
processing workflows in **three complementary ways**:

1. **Headless Cognitive Sidecar (\`Docker Compose + REST API v1\`)** — run \`api\` +
   \`worker\` (+ optional \`hipporag\`) alongside your Python, Node.js/TypeScript, Go,
   or CLI backend using expiring \`ServiceBearer\` tokens.
2. **Domain Agent Skill Extension (\`skills/*.md\`)** — add custom YAML-frontmatter
   Markdown skills alongside BerryBrain's **1,576 standardized Agent Skills** and
   query contextual matches via **GET /api/v1/ai/skills?query=...&task_type=ask**.
3. **5-Invariant Architectural Blueprint** — adopt BerryBrain's canonical-vs-derived
   separation, ontology + Judge admission gate, dependency-propagating provenance
   repair, reversible feedback ledger (\`model_weights_updated=false\`), and
   corpus-aware two-tier retrieval inside your own RAG or agent-memory stack.

### Discovery & OpenAPI

- Discovery: **GET /api/v1**.
- Machine-readable contract: **GET /api/v1/openapi.json**.
- Interactive documentation: **GET /api/v1/docs**.
- Health & schema check (\`schema 25\` in v1.5.0): **GET /health**.
- Through the web proxy, prepend your mount (for example **/berrybrain**).

### Authentication & core integration workflow

Use an independent, expiring **Bearer service token** on your application's
backend. The owner issues it with **POST /api/v1/security/service-tokens** using
an authenticated browser session and its CSRF header. Issuing a token does not
rotate the worker token. Never put a service token in a public browser bundle.

- Discover physical vault namespaces via **GET /vault/namespaces** and filter or
  target notes with \`vault_id\`.
- Create/read notes through **/notes**, then update with **base_content_hash** to
  detect conflicting edits (HTTP 409 — never blindly overwrite).
- Poll **/notes/{path}/status** with bounded backoff for background assimilation.
- Use **/search**, snapshot-versioned **/graph/nodes**, **/graph/edges?compact=true**,
  **/graph/delta?since_version=**, W3C **/graph/ontology/export?format=json-ld|turtle**,
  and **POST /graph/infer** for evidence-grounded synthesis. Paths are relative to
  **/api/v1**. Inspect Ask status and citations: HTTP 200 is not proof of truth.

\`\`\`python
from examples.berrybrain_client import BerryBrainClient

bb = BerryBrainClient("http://127.0.0.1:8000", SERVICE_TOKEN)
note = bb.create_note("ADR-07", "# ADR-07\\nDerived state stays rebuildable.")
bb.wait_until_ready(note["path"], timeout_seconds=60)
ans = bb.ask("Why keep canonical Markdown separate from derived graphs?")
\`\`\`

This is one owner-managed **shared workspace**, not a multi-tenant platform.
Tokens do not isolate vaults, and service tokens cannot approve human Ask action
plans (\`GET /ask/action-plans/capabilities\` returns \`availableActions: []\` for
service tokens); administrative actions still require the owner. Some response
schemas remain generic. No general webhook or idempotency-key contract is promised.

See the [complete integration guide](${GITHUB_URL}/blob/main/docs/api.md),
[architecture incorporation guide](${GITHUB_URL}/blob/main/docs/integrating-berrybrain-architecture.md),
[Python client example](${GITHUB_URL}/blob/main/examples/berrybrain_client.py), and
[Node.js / ESM client example](${GITHUB_URL}/blob/main/examples/berrybrain_client.mjs)
for authentication, pagination, errors, limits, and deployment details.`,
  },
  {
    id: "introduction",
    title: "Introduction",
    category: "Overview & Architecture",
    summary: "Getting started with BerryBrain as a local-first workspace app or as a portable consistency layer for RAG.",
    md: `## Introduction

BerryBrain is a local-first knowledge workspace built around a reusable RAG architecture. It turns plain Markdown notes and attached files into an ontology graph with tracked provenance, multi-note insights, and cited answers.

You can run BerryBrain directly as a self-hosted application for personal or team research, or apply its lifecycle and retrieval rules inside another RAG pipeline.

BerryBrain is free and source-available for non-commercial use. There are no central cloud accounts, SaaS lock-in, or feature gates; the full codebase, API docs, and client examples live on GitHub.`,
  },
  {
    id: "what-is",
    title: "What is BerryBrain",
    category: "Overview & Architecture",
    summary: "How BerryBrain combines human-owned Markdown files with inspectable automated processing.",
    md: `## What is BerryBrain

BerryBrain is built so human-authored notes and automated AI indexes never overwrite one another:

- **Files remain the source of truth:** Plain Markdown files stay on disk inside named physical vaults, alongside optional PDF, OCR image, and audio or video attachments.
- **Background jobs keep state current:** An asynchronous worker parses, classifies, validates, and connects concepts into a typed semantic ontology graph.
- **Edits clean up derived state safely:** Updating or removing a note detaches outdated provenance, recalculates support on shared items, and removes orphaned claims without forcing a full rebuild.
- **Decisions stay traceable:** Relationships, insights, and Ask responses record which provider, model, skill, and source passages produced them.

Because the architecture separates storage, worker jobs, and presentation through a versioned HTTP API, you can use the included web app or integrate only the backend into your own system.`,
  },
  {
    id: "quickstart",
    title: "Quickstart",
    category: "Using the Product",
    summary: "Launch the full BerryBrain product locally in 4 commands with Docker Compose.",
    md: `## Quickstart

### Fast local run
\`\`\`bash
git clone https://github.com/imsouza/berrybrain
cd berrybrain
cp .env.example .env
docker compose up -d
\`\`\`

Open:

- Web workspace & landing page: \`http://localhost:3000\`
- API health & schema check: \`http://localhost:8000/health\`
- Interactive OpenAPI Swagger UI: \`http://localhost:8000/api/v1/docs\`

### First-run flow in 60 seconds
1. Open the landing page and click **Set up BerryBrain** (or **Open BerryBrain**).
2. Create your single local owner account.
3. In the AI setup modal, choose **Local (Ollama)** or **Cloud (OpenAI-compatible)** and click **Auto Config**—BerryBrain probes live model compatibility across Main, Embeddings, Judge, and HippoRAG slots automatically.

### Production URL (subpath hosting)
The public landing and app can also be served behind a reverse proxy at:

\`\`\`txt
https://your-domain.example/berrybrain
\`\`\`

Set the web env values to:

\`\`\`bash
NEXT_PUBLIC_BERRYBRAIN_BASE_PATH=/berrybrain
NEXT_PUBLIC_BERRYBRAIN_ASSET_PREFIX=/berrybrain
NEXT_PUBLIC_BERRYBRAIN_API_URL=/berrybrain
\`\`\`

Expose only the web/reverse-proxy entrypoint. Keep the raw API port private.`,
  },
  {
    id: "source-model",
    title: "Source and license model",
    category: "Overview & Architecture",
    summary: "Source-available, self-hosted, zero SaaS lock-in, and portable Markdown vaults.",
    md: `## Source and license model

BerryBrain is a source-available, self-hosted product. The core is free for personal,
educational, research, and internal non-commercial use; commercial use requires written
permission under the repository license.

- **No hosted account required**: setup creates one local owner account for the instance.
- **No billing system in core**: all features are available in the codebase.
- **Donations are optional**: operators can link PayPal, card, Pix, or another donation page
  outside the core app.
- **Portable knowledge**: Markdown files remain inspectable and the stack is Docker-friendly.
- **GitHub-first distribution**: source, issues, and releases live in the repository.

Repository:

\`\`\`txt
https://github.com/imsouza/berrybrain
\`\`\``,
  },
  {
    id: "concepts",
    title: "Core concepts",
    category: "Overview & Architecture",
    summary: "Notes, Concepts, Knowledge Graph, Insights, Autopilot, Evidence Support, and Single Owner Workspace.",
    md: `## Core concepts

### Notes (Canonical Sources)
Plain Markdown files in your physical vaults. They never leave your machine unless you explicitly configure an
external cloud provider. Notes are real files on disk, so they survive restarts and are trivial to back up or version with Git.

### Concepts & Ontology Nodes
Ideas, entities, topics, and definitions detected from your notes and validated against SKOS, PROV-O, schema.org, and OWL domain/range rules.

### Knowledge Graph
Notes, concepts, gaps, insights, and attachments become connected **typed nodes** and **directed edges**. The
graph is your live, inspectable map of how ideas relate—and the structural backbone for multi-hop retrieval.

### Insights
Higher-level discoveries—knowledge gaps, contradictions, study paths, and synthesis notes—each backed by multi-note provenance (\`>= 2\` supporting notes), a **bounded evidence-support interval**, and explicit **Accept** or **Reject** actions.

### Autopilot
The recoverable background worker pipeline that keeps derived knowledge synchronized whenever you write, edit, move, or delete a note.

### Single Local Owner Account
BerryBrain is designed as a self-hosted personal or team-shared workspace. One local owner account controls
the instance, settings, provider keys, service tokens, and vault access.

### Evidence & Provenance
The recorded provider, model, prompt version, status, and exact source notes for every AI-assisted
result. Evidence is what makes BerryBrain accountable rather than a black box.`,
  },
  {
    id: "architecture",
    title: "Architecture",
    category: "Overview & Architecture",
    summary: "How the web UI, FastAPI backend, async worker, and optional HippoRAG sidecar collaborate.",
    md: `## Architecture

BerryBrain separates canonical storage, asynchronous inference, admission policy, and presentation across small, composable services:

| Service | Role |
| --- | --- |
| **api** | FastAPI backend: local auth, setup, physical vaults, notes, jobs, ontology graph, Ask, insights, and REST API v1. |
| **web** | Next.js app: public landing/docs pages and the authenticated workspace UI (Home, Editor, Graph, Ask, Activity, Monitor). |
| **worker** | Executes the recoverable autopilot pipeline (parse → classify → assimilate → embed → Judge → connect → expand → insights). |
| **hipporag** | Optional internal sidecar for personalized PageRank multi-hop retrieval and graph triple synchronization. |
| **nginx** | Optional reverse proxy: TLS termination, static assets, and same-origin \`/api\` routing. |

### End-to-end lifecycle flow

1. **Capture:** You write or edit a Markdown note in the web app (or push a document via \`POST /api/v1/notes\` from your own RAG backend).
2. **Reconcile:** The API versions the note, detaches stale provenance from previous versions of that file, and queues a bounded worker job.
3. **Validate:** The **worker** extracts candidate concepts and edges, enforces ontology domain/range rules and the **RAG Judge** gate, applies your human feedback ledger, and quarantines noisy candidates.
4. **Retrieve & Synthesize:** When you query **Ask** (or call \`POST /api/v1/graph/infer\`), BerryBrain fuses lexical BM25, dense vectors, and validated graph links, reranks the expanded candidate pool with a local Cross-Encoder, and generates a citation-grounded answer.
5. **Adapt:** Confirming, ignoring, or deleting any graph artifact updates an auditable, reversible policy ledger (\`model_weights_updated=false\`).

The API port should **never** be exposed directly to the public internet; publish the reverse-proxy/web entrypoint and keep \`api\` on the internal Docker network.`,
  },
  {
    id: "system-requirements",
    title: "System requirements",
    category: "Using the Product",
    summary: "Hardware baselines for Cloud AI mode, Local Ollama mode, and edge/workstation deployments.",
    md: `## System requirements

The values below are deployment baselines, not model-quality benchmarks. Storage grows with
your notes, attachments, extracted text, embeddings, backups, and local model files.

| Profile | CPU | Memory | Free storage | Suitable for |
| --- | ---: | ---: | ---: | --- |
| Minimum, cloud AI | 2 x86-64/ARM64 cores | 4 GB RAM | 10 GB SSD | Small vault, local ONNX retrieval + cloud LLM reader. |
| Recommended, cloud AI | 4 cores | 8 GB RAM | 20+ GB SSD | Daily use, OCR/Whisper attachments, and concurrent services. |
| Recommended, local AI | 6+ cores | 16 GB RAM | 30+ GB SSD | Quantized 7B–8B Ollama models and moderate vaults. |
| Larger local models | 8+ cores and supported GPU | 32+ GB RAM/VRAM as required | 60+ GB SSD | Larger context windows and higher local throughput. |

Required software:

- 64-bit Linux host or Linux VM with a recent Docker Engine and Docker Compose v2.
- A modern Chromium, Firefox, or Safari browser.
- HTTPS for public deployments and PWA installation outside \`localhost\`.
- Ollama plus an installed model for Local mode, **or** an OpenAI-compatible provider URL,
  API key, and model for Cloud mode.

The baseline does not include the disk or RAM required by your chosen Ollama model. Check the
model artifact size before downloading it. Keep the API port private and use a same-origin TLS
reverse proxy for public deployments.`,
  },
  {
    id: "installation",
    title: "Installation",
    category: "Using the Product",
    summary: "Step-by-step self-hosting guide with Docker Compose, environment secrets, and reverse proxy setup.",
    md: `## Installation (self-hosting)

### Prerequisites
- A Linux host with Docker and Docker Compose.
- A domain (for TLS) or a local network address for testing.
- A strong local owner password, or the local/dev default owner for first-run testing.

### Step 1 — Clone
\`\`\`bash
git clone https://github.com/imsouza/berrybrain
cd berrybrain
\`\`\`

### Step 2 — Configure environment
\`\`\`bash
cp .env.example .env
\`\`\`
Edit \`.env\` and set at least:
- \`BERRYBRAIN_SESSION_SECRET\` — long random secret for sessions and password hashing.
- \`BERRYBRAIN_API_TOKEN\` — random bearer token for internal worker-to-API communication.
- \`BERRYBRAIN_ADMIN_EMAIL\` — legacy environment name for the single local owner email.
- \`BERRYBRAIN_OWNER_USERNAME\` — owner login alias; defaults to \`admin\`.
- \`BERRYBRAIN_ENABLE_DEFAULT_OWNER\` — creates the default owner on local/dev startup when true.
- \`BERRYBRAIN_DEFAULT_OWNER_PASSWORD\` — local/dev default password; never use it for public production.
- \`BERRYBRAIN_CORS_ORIGINS\` — the exact public web origins.
- \`BERRYBRAIN_ALLOWED_HOSTS\` — hostnames accepted by the API.
- \`BERRYBRAIN_DONATION_URL\` — optional external donation link.

Generate secrets:

\`\`\`bash
python -c "import secrets; print(secrets.token_hex(32))"
\`\`\`

### Step 3 — Start
\`\`\`bash
docker compose up -d
\`\`\`
This starts the web app, API, and Worker. The Worker is mandatory because it executes the
background cognitive pipeline.

### Step 4 — Verify services & logs
\`\`\`bash
docker compose ps
docker compose logs -f api web worker
\`\`\`

### Step 5 — Reverse proxy
Expose **only** the web entrypoint. Do **not** expose the API port publicly.`,
  },
  {
    id: "first-run",
    title: "First run & onboarding",
    category: "Using the Product",
    summary: "One-shot local owner creation, guided tour, and exclusive Cloud XOR Local AI activation.",
    md: `## First run & onboarding

### Configure a self-hosted instance
1. Clone the repository from GitHub.
2. Configure \`.env\`.
3. Start the Docker stack.
4. Choose **Setup** on the landing page and create the local owner account when prompted.
5. The guided tour opens. You may skip the tour, but not provider configuration.
6. Choose Local or Cloud AI and finish the required provider setup (in one click with **Auto Config** or manually).

The setup endpoint is one-shot. After the configured owner exists, setup returns
\`Instance already configured\`.

The default local username alias is \`admin\`, configurable with
\`BERRYBRAIN_OWNER_USERNAME\`. Local/dev instances can enable the default owner with:

- username: \`admin\`
- password: \`BerryBrain123!\`

This convenience is blocked when \`BERRYBRAIN_ENV=production\`. Change the password before
exposing any instance publicly, or disable \`BERRYBRAIN_ENABLE_DEFAULT_OWNER\` and create the
owner through Setup.

### AI setup (mandatory until configured)
On first login the **AI setup** modal opens automatically. Choose:

- **Local** — uses Ollama on your machine (no API key).
- **Cloud API** — uses NVIDIA NIM, OpenAI, DeepSeek, OpenRouter, Groq, or another OpenAI-compatible provider.

Until you finish this step, the setup reappears on every load. This guarantees the system is
never silently unconfigured.

The configuration contract is exclusive: one active mode, **Cloud XOR Local**. Main
generation, embeddings, Judge, and HippoRAG each have an explicit model slot. BerryBrain
validates the complete configuration before AI jobs can run, so legacy mixed settings cannot
silently choose a provider.

### Guided tour
A short tour runs **once** on first use, explaining capture, autopilot, graph, insights, and
session controls. **Skip** moves directly to AI setup; it does not dismiss onboarding. The
completion state is stored in the local database, so a clean instance always starts with the
tour. Reopen it anytime from the guide (?) button.`,
  },
  {
    id: "pwa",
    title: "Installable PWA",
    category: "Using the Product",
    summary: "Install BerryBrain as a desktop or mobile Progressive Web App with strict private-cache hygiene.",
    md: `## Install BerryBrain as a PWA

BerryBrain can be installed from a supported browser and opens directly in \`/brain\`.

1. Serve the instance through HTTPS, or open it on \`localhost\`.
2. Sign in and open **BerryBrain**.
3. Use the browser's **Install app** action.

Security behavior:

- API responses, authenticated pages, and note contents are not stored in the Service Worker cache.
- Static assets are cached for reliable loading.
- When the server is unreachable, a neutral offline page is shown instead of stale private content.
- Editing and cognitive processing still require a connection to your self-hosted server.`,
  },
  {
    id: "ai-providers",
    title: "Configuring AI providers",
    category: "Using the Product",
    summary: "1-Click Auto Config with live compatibility probes for Local Ollama and Cloud OpenAI-compatible APIs.",
    md: `## Configuring AI providers

### 1-Click Auto Config (recommended in v1.5)
Both Local (Ollama) and Cloud OpenAI-compatible setup flows support **1-Click Auto Config**:

1. Choose **Local / Ollama** or **Cloud**, select a provider preset (or custom URL), and supply
   your API key when using Cloud.
2. Click **Auto Config**. BerryBrain discovers available models from the active endpoint, assigns
   capability-appropriate **Main**, **Embeddings**, **Judge**, and **HippoRAG** slots automatically,
   handles provider rate-limit fallbacks cleanly, and displays a live step-by-step compatibility
   progress bar while verifying chat, embedding, and structured-output contracts.
3. Review the verified slots and click **Finish setup** (or switch to manual per-role selection at
   any time).

### Local (Ollama) — manual step by step
1. Install Ollama for your OS and start it (\`ollama serve\`).
2. Pull your desired generation and embedding models.
3. In BerryBrain AI setup, choose **Local / Ollama**.
4. Keep the Docker default URL \`http://host.docker.internal:11434\`, or enter an address
   reachable from the API and Worker containers.
5. Run **Auto Config** or manually assign each model slot, run compatibility tests, and finish.
   Nothing leaves your machine; no API key is required.

### Cloud API — manual step by step
1. Get an API key from an OpenAI-compatible provider such as NVIDIA NIM, OpenAI,
   OpenRouter, Groq, Gemini (OpenAI-compatible endpoint), or DeepSeek.
2. In AI setup, choose **Cloud**.
3. Choose the provider preset (which fills the base URL automatically) and paste your **API key**.
4. Click **Auto Config** for one-click verified slot assignment, or click **Load models** to choose
   each role's model manually and run compatibility tests.
5. Click **Finish setup**.

If the provider returns models as strings, OpenAI-style \`data[].id\`, or another common
\`id/name/model\` object shape, BerryBrain normalizes the list before rendering the model
selector. Presets store provider base URLs, while the selected provider and model slots are
persisted in Settings. Custom OpenAI-compatible endpoints remain editable.

### A local model for background work
Most model calls are background work: concepts, connections, insights, and the Judge. In the
**Main model** step, select **Use a local Ollama model for background work** and enter the address
of an Ollama server on this computer or on another one of your network. The main model still
answers Ask. Background work has no cost per call and never falls back to the cloud: while that
server is off, its jobs wait in the queue. A very small computer is slow with a local model.

### Provider setup is required
BerryBrain does not allow onboarding to finish without a validated Local or Cloud configuration.
The main, embeddings, Judge, and HippoRAG slots are all Local or all Cloud. The only exception is
the optional background model, which can move work from the cloud to your own computer and never
the other way, so private vault content never crosses into a cloud endpoint silently.`,
  },
  {
    id: "rag-judge",
    title: "RAG Judge",
    category: "Overview & Architecture",
    summary: "Deterministic, single-model, and multi-model committee validation gates that quarantine noise before it enters retrieval.",
    md: `## RAG Judge

The Judge is a validation layer for generated knowledge. It is not the same thing as the
model that writes an answer or proposes an edge. In both the BerryBrain product and any external RAG system that adopts the BerryBrain Architecture, the Judge acts as an **admission gate** between raw extraction and your trusted knowledge graph.

### Modes

| Mode | Uses LLM? | Purpose |
| --- | --- | --- |
| \`deterministic\` | No | Fast rule-based ontology domain/range and lexical hygiene checks. |
| \`single_model\` | Yes, one configured model | Evaluates grounding, evidence, confidence, and contradiction risk. |
| \`committee\` | Yes, multiple configured judges | Multi-model voting for high-impact nodes, edges, and insights. |

### Configuration behavior

- The Judge always resolves the provider/model slot saved in the active AI configuration.
- Local mode lists installed Ollama models; choose the Judge model explicitly.
- Cloud presets reuse the selected provider endpoint and key, but the Judge model is explicit.
- The default committee ranks models returned by the active provider, then verifies each candidate
  with the same structured-response route used by the Judge. Catalog presence alone is insufficient.
- Only compatibility-tested models can be assigned to faithfulness, relevance, and contradiction.
  Fixed provider model IDs are never assumed.
- Settings supports two to five judges and editable model, role, and evaluation focus per slot.
- The generator and non-text model categories are excluded from committee eligibility.
- If fewer than two eligible models exist, BerryBrain remains in \`single_model\` mode.
- Failed committee members remain auditable but do not vote or lower the aggregate score.
- A generator model cannot judge its own high-impact output in committee mode.

### Enforcement gate

Strict enforcement requires calibration evidence:

- at least 100 judge evaluations;
- at least 30 human reviews;
- weighted kappa >= 0.70;
- false acceptance <= 5%;
- false rejection <= 10%.

The current release-candidate validation includes 100 evaluations and 30 authored synthetic
reference labels. It reports \`weighted_kappa=0.9801\`, but explicitly remains
\`classification=synthetic-regression\`, \`total_human_reviews=0\`, and \`calibrated=false\`.
This verifies regression behavior; it does not satisfy the human-calibration gate.`,
  },
  {
    id: "hipporag",
    title: "HippoRAG",
    category: "Overview & Architecture",
    summary: "Optional graph-aware retrieval sidecar and how structural link traversal complements Cross-Encoder reranking.",
    md: `## HippoRAG

HippoRAG is an optional sidecar for multi-hop retrieval. It helps answer questions that need
connections across separate notes, but it does **not** replace the canonical BerryBrain graph.

### Safety model

- Disabled by default.
- Runs as an optional Docker profile, not in the core API image.
- Stays on the internal Docker network by default.
- Falls back to standard lexical/vector/graph retrieval when disabled or unavailable.
- Suggested facts must remain evidence-backed and Judge-reviewable before promotion.
- Worker jobs call the sidecar for index, delete, reconcile, and rebuild operations.
- Nested note paths are preserved as document IDs and operations are idempotent.

### When it helps (and what our benchmarks show)

Use structural graph traversal and HippoRAG for associative, multi-hop questions across linked notes. Controlled cross-corpus experiments in the BerryBrain research study show two complementary mechanisms:
1. **Candidate-pool expansion + local Cross-Encoder reranking (\`ms-marco-MiniLM-L-6-v2\`)** delivers consistent Recall@10 and answer-coverage gains across both open-extraction corpora and curated vaults.
2. **Explicit entity/title links** (\`[[wikilinks]]\`, curated ontology edges, entity bridges) provide an additional statistically significant multi-hop Recall@10 boost over equal-budget hybrid baselines.

### Release gate

The current internal benchmark requires:

- HippoRAG multi-hop recall improvement >= 10 percentage points;
- factual recall regression <= 2 percentage points;
- citation precision >= 0.95;
- faithfulness >= 0.90;
- negative cases rejected.

The current internal report passes with multi-hop recall gain \`0.25\`.`,
  },
  {
    id: "pipeline",
    title: "The Autopilot pipeline",
    category: "Using the Product",
    summary: "The 9-stage background worker lifecycle that turns raw Markdown and attachments into validated graph knowledge.",
    md: `## The Autopilot pipeline

Whenever you create or edit a note, the pipeline runs:

1. **PARSE_NOTE** — reads the Markdown and extracts explicit links and structure.
2. **CLASSIFY_NOTE** — detects the note type and domain context.
3. **ASSIMILATE_NOTE** — extracts candidate concepts, entities, and topics.
4. **EXTRACT_CONTEXT / TOPICS / ENTITIES** — builds deeper semantic profiles.
5. **GENERATE_EMBEDDING** — computes similarity vectors (using the configured embedding slot).
6. **FIND_CONNECTIONS / INFER_CONNECTIONS** — links related notes and concepts under ontology rules.
7. **EXPAND_KNOWLEDGE_GRAPH** — commits validated nodes and edges and quarantines noise.
8. **GENERATE_GRAPH_INSIGHTS** — synthesizes multi-note gaps, contradictions, and study paths.
9. **UPDATE_GRAPH_STATS** — refreshes cluster assignments, counts, and health metrics.

Attachments use their own \`PROCESS_ATTACHMENT\` job. Supported paths include PDF/document
text extraction, Tesseract image OCR, and local Faster Whisper audio/video transcription.
Successful extraction becomes searchable chunks and traceable graph evidence.

Follow each step in **Activity** (sidebar) and **Monitor / Jobs**. Use **Scan vault** after
importing files externally. A rename-safe job reference follows the stable note ID and content
hash, so queued work continues on the current path instead of failing with a false 404.

The canonical note node is committed synchronously with the note record, so Graph can show the
note immediately. Derived stages continue in the background. Processing status exposes the active
stage, elapsed time, graph readiness, degraded failures, and an ETA calculated from medians of real
completed stage durations. BerryBrain does not assign a fixed processing time.`,
  },
  {
    id: "cognitive-attachments",
    title: "Cognitive attachments",
    category: "Using the Product",
    summary: "Sandboxed PDF extraction, Tesseract OCR, and Faster Whisper audio/video transcription linked directly to graph provenance.",
    md: `## Cognitive attachments

Attachments are knowledge sources, not passive downloads.

- **PDF and documents**: page-aware text extraction for searchable evidence.
- **Images**: local Tesseract OCR with configurable language and timeout.
- **Audio and video**: local Faster Whisper transcription with timestamps and confidence.
- **Knowledge Base**: extracted text is chunked and included in hybrid retrieval.
- **Knowledge Graph**: processed files become attachment nodes linked to their source note.
- **Provenance**: evidence keeps attachment ID, extractor, model, page or timestamp, and status.

Extraction runs in a constrained subprocess with fixed arguments, bounded resources,
\`no_new_privs\`, limited output, and no shell interpolation. File-size limits are configured
separately for image, audio, video, and other attachments in **Settings**.

### OCR languages

The OCR language value is passed directly to Tesseract's \`-l\` option. A code works only
when its matching \`traineddata\` package is installed in the API image. The default image
includes \`eng\` and \`osd\`; changing Settings to \`spa\`, \`deu\`, \`fra\`, or another
code does not download that language automatically.

Install the required Debian package, rebuild the API, and verify the result:

\`\`\`dockerfile
RUN apt-get update \\
    && apt-get install -y --no-install-recommends \\
       tesseract-ocr tesseract-ocr-spa tesseract-ocr-deu \\
    && rm -rf /var/lib/apt/lists/*
\`\`\`

\`\`\`bash
docker compose build api
docker compose up -d api
docker compose exec api tesseract --list-langs
\`\`\`

Use \`eng+spa\` for multilingual documents after both packs are installed. Missing or invalid
language data makes the OCR job fail. This requirement applies to every Tesseract language.`,
  },
  {
    id: "notes",
    title: "Writing & organizing notes",
    category: "Using the Product",
    summary: "How edits, renames, moves, and deletions preserve identity and trigger scoped provenance repair.",
    md: `## Writing & organizing notes

- **Write fast**: use the Home box, "New note", or **Ctrl+K**.
- **Always edit immediately**: New note opens the editor from every application page.
- **Link notes**: type \`[[Note Name]]\` to create a backlink.
- **Interactive task lists**: toggle \`- [ ]\` and \`- [x]\` checkboxes directly in Preview and Split Mode.
- **Drafts**: saved as real files in the vault \`inbox\` folder.
- **Folders and notes**: drag to reorder them in the sidebar; rename, move, and delete there.
- **Language**: notes keep their original language when you switch the UI language.
- **Scan vault**: re-read disk to import external Markdown.

### Edit, move, and delete lifecycle

Notes are the source of truth; derived knowledge must follow their current state.

| Operation | What BerryBrain does |
| --- | --- |
| Meaningful content edit | Supersedes older pending work, removes that note's stale semantic provenance, preserves evidence shared by other notes, recalculates shared confidence, and queues only affected stages. |
| Whitespace-only edit | Updates the file/version without discarding semantic nodes or edges. |
| Rename or move | Preserves the stable note ID and canonical graph node, updates paths and internal links, then refreshes path-dependent graph data. |
| Delete | Removes the file, note record, note connections, generated metadata, embeddings, canonical note node, and that note's provenance. Orphaned derived nodes/edges are removed; shared artifacts retain remaining sources and get recalculated confidence. |
| External filesystem change | Vault scan applies the same rules. A unique moved file is recognized by content hash so it is not treated as delete plus create. |

After deletion, BerryBrain queues graph expansion, insight reconciliation, cluster recalculation,
graph statistics, and HippoRAG synchronization. These jobs repair global topology; they do not
restore deleted content.

### Planned: searchable note references with \`@--\`

This feature is documented for a future version and is **not available in the current release**.
Typing \`@\` in the editor will open a searchable dropdown containing notes from the complete
vault. Selecting a result will insert a readable \`@--Note title\` reference backed by the target
note's stable identity.

The explicit reference will create user-authored provenance for a typed \`references\` relationship,
backlinks, retrieval seeding, and affected-scope reassimilation. It will be a strong correlation
signal, not proof that two notes share a semantic context: ontology validation, evidence quality,
feedback policy, and clustering thresholds must still prevent unrelated notes from being merged.

The implementation plan covers keyboard navigation, title/path/alias search, duplicate-title
disambiguation, rename and move stability, deleted-target handling, Markdown portability, parsing,
graph invalidation, and performance for large vaults.`,
  },
  {
    id: "graph",
    title: "The knowledge graph",
    category: "Using the Product",
    summary: "Interactive D3/Canvas ontology graph with SKOS/PROV-O/OWL validation, read-only evidence support, and durable deletion feedback.",
    md: `## The knowledge graph

The graph is where notes, concepts, entities, topics, gaps, and insights become inspectable.

- **Open** it from the top bar.
- **Click a node** to zoom in and open a full page without replacing the vault sidebar or navbar.
- **Drag a node** to pin its position without opening it. Movement is separated from a click.
- **Hover a node** for a nearby summary of its content, ontology type, context cluster,
  calculated confidence, semantic state, provenance, path, and directed relationships.
- **Edit a node** from that page. BerryBrain validates name/type against current evidence,
  invalidates old confidence, and queues Judge, enrichment, graph, cluster, and stats recalculation.
- **Evidence support is read-only** and shows a nominal 95% bounded-signal interval, scored-signal
  count, method, and factors. It is not a calibrated probability of factual correctness.
- **Confirm** a suggested node (green) to validate it.
- **Pending** artifacts use a neutral beige channel; status is never encoded by topic color alone.
- Node enrichment runs automatically after changes and during agent monitoring.
- **Recalculate connections** from the Home graph card.
- **Open note** jumps to the source note.
- **Ask** starts a grounded question from the selected node and can continue in Flow.
- **Delete** removes a non-note node and its incident edges, expires dependent insights, returns to
  Graph, and shows progress while only the affected semantic neighborhood is recalculated.

Every node type has exclusive geometry. Context determines cluster color, except note roots stay
Berry red and insights are highlighted rectangles. Labels render once, adapt the bounded node
geometry, wrap to three lines, and truncate after 58 characters. Pending semantic nodes receive
provisional context colors instead of a generic pending color.

Graph deletion is durable contextual feedback. Refresh and later graph expansion cannot make the
same generated identity visible again from the same or an overlapping source scope. BerryBrain
quarantines such a candidate, while unrelated contexts remain free to use the same valid term.

The ontology maps internal types and roles to SKOS, PROV-O, schema.org, RDF, OWL, and Dublin Core.
Canonical edges include \`mentions\`, \`references\`, \`derived_from\`, \`supports\`,
\`contradicts\`, \`broader\`, \`narrower\`, \`instance_of\`, \`part_of\`,
\`prerequisite_for\`, \`example_of\`, \`applies_to\`, \`attached_to\`,
\`contextualizes\`, and symmetric relations. Domain, range, and direction are validated.
Generic metadata labels, sentences posing as concepts, and invalid endpoint combinations enter
semantic quarantine outside graph and RAG until reviewed.

The graph loads progressively, applies deltas, computes layout in a worker, and uses canvas
level-of-detail for large datasets. **Back to graph** restores the complete graph state;
**Back to Home** returns to Brain home.

Confirm good nodes and ignore weak suggestions to keep the graph clean and meaningful.`,
  },
  {
    id: "ask-flow-research",
    title: "Ask, Flow & graph research",
    category: "Using the Product",
    summary: "Evidence-grounded Q&A, multi-turn Flow sessions, voice input, and 24h web-grounded gap verification.",
    md: `## Ask, Flow & graph research

### Ask and Flow

Ask returns a grounded answer only when BerryBrain can attach evidence. **Continue in Flow**
creates a persistent multi-turn session, preserves evidence IDs in order, isolates concurrent
sessions, and supports cancellation. A grounded Flow answer can be saved directly as an insight.
Flow is useful when a follow-up depends on prior grounded turns; one-shot questions do not need it.
Home Ask and Graph Ask open the dedicated Ask workspace and support browser speech recognition.
Listening renders a live Web Audio waveform. On local HTTP, BerryBrain links to the configured
HTTPS address when the browser blocks microphone access. Permission, device, network, and
no-speech failures remain visible. Provider/model and inference provenance remain visible.

The Ask workspace immediately builds a question queue and topic cloud from live nodes, typed
relationships, clusters, insights, and gaps. AI refreshes that queue in the background. Every AI
question is validated against live node IDs and exact graph labels before it is cached for the
current graph version. Graph changes invalidate the cache. An empty graph produces no suggestions;
provider downtime never replaces available graph evidence with an empty queue.

Graph retrieval understands ontology class, relationship property, direction, aliases, and the
lower bound of calculated confidence. Quarantined artifacts never enter retrieval. HippoRAG is
synchronized after graph expansion with canonical triples that survive sidecar rebuilds.

### Research gaps

**Research gaps** is a graph-wide maintenance command. It plans unresolved gaps, runs as observable
background work, stores external text as untrusted evidence, rejects unsafe result URLs, and
requires explicit confirmation before knowledge promotion. It is useful for missing or uncertain
external facts, but unnecessary when local evidence is sufficient.

Automatic enrichment handles graph artifacts internally. Use Research gaps only when the graph
needs evidence beyond the local vault. Research progress and failures remain visible in Monitor.`,
  },
  {
    id: "vaults-skills-actions",
    title: "Vaults, 1,576 Agent Skills & Action Plans",
    category: "Using the Product",
    summary: "Physical Markdown vaults, @note/@vault/@node mentions, supervised Action Plans, line-level editor diffs, and 1,576 Agent Skills.",
    md: `## Vaults, 1,576 Agent Skills & supervised Action Plans

### First-class physical Vaults & sorting
BerryBrain v1.5 organizes notes across **named physical vaults** (\`GET /api/v1/vault/namespaces\`)
within the single owner-managed shared workspace:

- Switch between **All Vaults** and any specific vault to filter Notes, Home, Graph, Ask,
  Activity, and Monitor consistently, while legacy or unassigned notes remain accessible.
- Toggle sidebar ordering between **Recent** and **A–Z** without altering filesystem paths.
- Named vaults are organizational Markdown namespaces, not multi-user ACL boundaries.

### Typed \`@\` references & supervised Ask Action Plans
- **Typed mentions**: reference \`@note\`, \`@folder\`, \`@vault\`, or \`@node\` directly in Ask with
  composer autocomplete, automatic duplicate-title disambiguation, and **Focus in Graph** centering.
- **Supervised writes**: Ask never writes to disk silently. Proposed plans (\`create_note\`,
  \`create_vault_and_note\`, \`enrich_note\`) display the exact Markdown preview and require explicit
  human session + CSRF approval in either **Approve Full** (\`approve_full\`) or step-by-step
  **Ask for Approval** (\`ask_for_approval\`, with automatic empty-vault rollback on cancellation).
  Saved Ask drafts remain uncitable by RAG until you review and confirm their current SHA-256 hash.
- **Editor Ask line-level diffs**: open Ask beside the active note editor, scope assistance to
  \`selected_block\`, \`current_section\`, or \`entire_note\`, and inspect a line-level diff before
  applying changes to your editor buffer.

### 1,576 Markdown Agent Skills & 24h Enrich AI
- **Context-routed skills (\`skills/\`)**: 15 core BerryBrain priority-1 skills (IMRaD/JBCS/IEEE
  scientific articles, PRISMA systematic reviews, theses/TCC, RFCs/ADRs, study guides, formal proofs),
  177 scientific skills, 1,100 scientific reference modules, 265 Fabric patterns, and 19 Anthropic
  workflow skills activate automatically by prompt intent (\`GET /api/v1/ai/skills\`). Every skill is
  bound by BerryBrain's Mandatory Epistemic Protocol: canonical vault evidence always overrides
  parametric model memory, and claims must cite \`[Title](bbref:<evidenceId>)\`.
- **24h web-grounded validation**: continuous 24-hour background enrichment verifies unresolved or
  low-support graph claims against external web sources and records explicit stances
  (\`source_supports\`, \`source_expands\`, \`source_contradicts\`) without overwriting canonical Markdown.`,
  },
  {
    id: "graph-performance",
    title: "Graph performance",
    category: "Operations & Evidence",
    summary: "API and browser rendering budgets up to 10,000 nodes and 40,000 edges.",
    md: `## Graph performance

The release gate exercises both API projection and browser interaction:

- API budget: 5,000 nodes and 20,000 edges, p95 under 5 seconds, payload under 16 MiB,
  peak memory under 512 MiB.
- Browser stress: 10,000 nodes and 40,000 edges with progressive pages, cold/warm checks,
  deterministic extreme-scale layout, canvas LOD, bitmap camera gestures, selected-node
  preservation, and interaction p95 measurement.
- Default pages: public and authenticated route navigation, script transfer, mobile overflow,
  accessibility, LCP, CLS, and interaction candidates.

The API exposes bounded graph pages and \`/api/v1/graph/delta?since_version=\`. When the delta
cannot be applied safely, \`requiresFullRefresh\` tells the client to reload canonical state.`,
  },
  {
    id: "insights",
    title: "Insights",
    category: "Using the Product",
    summary: "Multi-note discoveries with bounded evidence-support intervals and human accept/reject controls.",
    md: `## Insights

Insights are discoveries: knowledge gaps, central concepts, possible contradictions, study
paths, and suggested notes.

- Each insight requires provenance from at least two distinct supporting notes (\`MIN_INSIGHT_SUPPORT_NOTES = 2\`) and shows calculated evidence support with a **nominal 95% bounded-signal interval**;
  no scored signals means support is unavailable.
- Suggested insights appear as rectangular graph nodes with description and evidence.
- **Accept insight** confirms the proposal in the graph.
- **Reject insight** removes the proposal from active graph retrieval.
- Deterministic insights work without AI; AI insights add graph-evidence reasoning.
- The active agent monitor queues generation every 24 hours by default. The interval is
  configurable; the monitor itself cannot be disabled.
- Flow answers can be promoted to insights when they retain evidence.

Inspect confidence before relying on an insight, and create permanent notes from useful ones.`,
  },
  {
    id: "connections",
    title: "Connections",
    category: "Using the Product",
    summary: "Directed ontology edges with empirical-Bernstein-style support bounds and provenance tracking.",
    md: `## Connections

BerryBrain suggests connections automatically. They appear as directed, typed ontology edges.

Evidence support is calculated from distinct scored evidence, model, or user signals and stored
with its nominal 95% empirical-Bernstein-style bounds, scored-signal count, method, factors, and
timestamp. Provenance identifiers remain visible but do not inflate that count. This contract
covers concepts, note connections, graph nodes and edges, insights, cluster assignments, and graph
inferences. The interval is not a calibrated probability of truth. An artifact without scored
signals reports support as unavailable; users cannot edit the value.

- **Suggested** — proposed by the system, awaiting your decision.
- **Confirm** — becomes an official connection.
- **Ignore** — discarded.

Confirmed connections feed the Brain View and search; ignored ones keep the graph tidy.
The Legend explains each edge role and distinguishes symmetric relations from arrowed relations.`,
  },
  {
    id: "commands",
    title: "Command palette & shortcuts",
    category: "Using the Product",
    summary: "Keyboard-first navigation with Ctrl+K and Edit/Preview/Split markdown modes.",
    md: `## Command palette & shortcuts

Press **Ctrl+K** to open the command palette. From there you can:

- Search notes and commands.
- Create a new note or draft.
- Open the knowledge graph.
- Scan the vault.

Editor shortcuts:

| Shortcut | Action |
| --- | --- |
| **Ctrl+K** | Command palette |
| **Ctrl+S** | Save note |
| **Ctrl+K** (editor) | Commands |

Editor modes: **Edit**, **Preview**, **Split**.`,
  },
  {
    id: "account-recovery",
    title: "Account recovery & deletion",
    category: "Operations & Evidence",
    summary: "Resetting the owner password, erasing derived data while keeping settings, or factory-resetting the instance.",
    md: `## Account recovery & deletion

### Forgot the owner password

If SMTP is configured, choose **Forgot password** on the Login page and use the one-time code
sent to the configured owner email. If SMTP is not configured, reset the password locally on
the host without placing it in shell history:

\`\`\`bash
read -s SEED_ADMIN_PASSWORD
export SEED_ADMIN_PASSWORD
docker compose exec -e SEED_ADMIN_PASSWORD api python /app/scripts/seed_admin.py
unset SEED_ADMIN_PASSWORD
\`\`\`

This revokes the old password by replacing its hash and disables email 2FA unless
\`--enable-2fa\` is explicitly passed. If \`BERRYBRAIN_SESSION_SECRET\` changes, run this
recovery again because that secret is part of password verification.

### Remove only the local owner account

This keeps notes, graph data, and Settings, but revokes access and reopens one-time Setup:

\`\`\`bash
docker compose exec -e DELETE_OWNER_CONFIRM=DELETE_LOCAL_OWNER api \\
  python /app/scripts/delete_owner.py
\`\`\`

Create a new owner through **Setup** afterward. The explicit confirmation protects against
accidental lockout.

### Delete knowledge data but keep Settings

In **Settings → Danger zone**, use **Erase all data and keep settings**. This removes vault
notes and derived knowledge while preserving provider, appearance, and instance settings.

### Factory-reset the whole instance

Stop the stack, back up anything you need, remove the local runtime volumes/directories, and
start again. This removes the owner, settings, provider keys stored in the database, notes,
jobs, graph, and insights:

\`\`\`bash
docker compose down
rm -rf data/* vault/*
mkdir -p data vault
docker compose up -d
\`\`\`

Also remove any provider keys you deliberately placed in \`.env\`. Never commit \`.env\`, data,
vault content, backups, or exported diagnostics.`,
  },
  {
    id: "account-security",
    title: "Account & security",
    category: "Operations & Evidence",
    summary: "Argon2id passwords, CSRF headers, progressive lockout, expiring ServiceBearer tokens, and audit events.",
    md: `## Account & security

- **Single local owner account** with secure session cookies.
- **CSRF protection**: sensitive requests require an explicit header token.
- **Self-hosted setup** creates the owner once; public signup is disabled.
- **Owner boundary**: dangerous actions require the authenticated local owner session.
- **Abuse controls**: rate limits, progressive lockout, and audit events.
- **Sessions**: session cookies can be revoked by the local owner.
- **Danger operations**: backup, maintenance, settings danger, and system reset require authentication.
- **Setup protection**: one-shot owner creation is rate-limited and concurrency-safe.
- **Owner alias**: sign in as \`admin\` by default or configure another alias before startup.

Security controls block behavior, not tool names — they resist high-rate and replayed
requests from any interception tool.`,
  },
  {
    id: "workspace",
    title: "Workspace model",
    category: "Overview & Architecture",
    summary: "How the single owner-managed workspace and named physical vaults operate.",
    md: `## Workspace model

BerryBrain uses a single local workspace per self-hosted owner account.

Current behavior:

- The local vault is the source of truth.
- Settings, provider keys, jobs, graph data, and insight data belong to the local instance.
- Public signup and multi-tenant account management are intentionally not part of the core app.

Planned network automation:

- Discover trusted LAN devices or agents.
- Provision local sources automatically.
- Keep source ingestion auditable.

BerryBrain is not a SaaS user system. It is a self-hosted personal knowledge system.`,
  },
  {
    id: "privacy",
    title: "Privacy & your data",
    category: "Operations & Evidence",
    summary: "Local-first storage, opt-in cloud providers, encrypted API keys, and transparent provider traces.",
    md: `## Privacy & your data

- **Local-first**: notes stay in your vault unless you enable external providers.
- **Opt-in providers**: cloud AI and external enrichment are visible and traceable.
- **Separation**: account/session data is separate from note content.
- **Provider trace**: provider, model, purpose, status, and evidence are recorded.
- **Operator control**: self-hosted operators control backup, export, and deletion.

Never paste passwords, API keys, tokens, or private notes into support chats, issue trackers,
or logs.`,
  },
  {
    id: "monitor",
    title: "Activity, Monitor & Jobs",
    category: "Operations & Evidence",
    summary: "Real-time visibility into worker queues, active AI modes, dead-letter recovery, and graph health.",
    md: `## Activity, Monitor & Jobs

- **Monitor / Jobs**: queue, execution, and errors for each autopilot task.
- **Monitor / Agents**: which agent works now, on which note and with which model. The dashboard
  shows the same view. An agent moves only while a real job runs.
- **Monitor / AI usage**: calls and tokens per day, task, and model. Enter the price of each model
  to see the cost; a cost that cannot be known is shown as incomplete.
- **Activity**: a readable history of what the system did.
- **Diagnostics**: recover stuck or failed jobs.
- **Health**: worker, active AI mode, Judge, HippoRAG, queue, enrichment, and graph status.
- **Graph expand**: recompute connections from current notes.

Use these to observe the pipeline and recover from failures without losing data. AI activity uses
the resolved execution provider and model. Cloud mode uses Ollama only for the background work that
you assign to it; Local mode never invokes a cloud generation endpoint.`,
  },
  {
    id: "reliability",
    title: "Reliability & recovery",
    category: "Operations & Evidence",
    summary: "Leased jobs, idempotency keys, superseded-version protection, and scoped provenance repair.",
    md: `## Reliability & recovery

The Autopilot persists work before execution and treats each note version as immutable input.

- Structured pipeline runs, job dependencies, note version, content hash, and idempotency key.
- Atomic claim, lease, heartbeat, timeout, retry with backoff, circuit breaker, and dead-letter state.
- Superseded pipelines cannot overwrite results from a newer note version.
- AI failures remain visible failures; they do not become empty successful results.
- Enrichment jobs carry the current evidence fingerprint, skip stale or completed duplicates, and
  cool down for 15 minutes after a provider dead letter before automatic monitoring retries them.
- Canonical graph writes prevent duplicate nodes and edges during retry or reprocessing.
- Edit/delete provenance repair removes only evidence owned by the changed note, recalculates
  shared confidence from remaining sources, and deletes derived artifacts only when orphaned.
- Suggested graph artifacts can be confirmed, ignored, reprocessed, corrected, restored, or
  deleted. These decisions feed an auditable contextual admission policy; they do not fine-tune
  model weights.

Technical failures belong in **Monitor** and **Activity**. Knowledge insights remain limited to
claims supported by notes, concepts, connections, or processed attachments.`,
  },
  {
    id: "feedback-learning",
    title: "Feedback-driven learning",
    category: "Overview & Architecture",
    summary: "How human confirmations and deletions adapt admission policy without mutating LLM weights.",
    md: `## Feedback-driven learning

BerryBrain adapts its future policies from auditable, source-scoped user decisions. It does not
silently fine-tune model weights.

1. Note creation, material edits, rename, move, and deletion create durable learning events.
2. Node and edge confirmation, rejection, correction, restoration, merge, split, annotation, and
   deletion update contextual graph feedback.
3. Insight acceptance/rejection and Ask upvote/downvote/correction are recorded with provenance.
4. Before every AI job, the Worker loads applicable global or overlapping-note feedback.
5. Agents and Judges receive negative patterns, positive patterns, corrections, and annotations as
   bounded untrusted data.
6. The newest applicable signal wins for the same actor and target, but no signal bypasses evidence,
   ontology, or quality validation.

Navigation clicks and scrolling are operational interaction data, not semantic labels. Monitor
shows the policy version, event totals and direction, active graph feedback, latest event, and
\`model_weights_updated=false\`. This makes adaptation inspectable, reversible, and backup-safe.`,
  },
  {
    id: "settings",
    title: "Settings",
    category: "Using the Product",
    summary: "Appearance, AI slots, Judge committee roles, retrieval parameters, OCR/Whisper limits, and vault management.",
    md: `## Settings

- **Appearance**: theme (light/dark).
- **Language**: the interface and generated structures use English; source notes remain unchanged.
- **Fonts**: UI and editor font families and sizes.
- **AI**: choose exactly one Local or Cloud mode, then configure main, embedding, Judge, and HippoRAG model slots.
- **Judge**: select deterministic, single-model, or committee mode; edit committee count, models,
  evaluation roles, and role-specific focus; or reapply compatibility-tested defaults from the
  active provider.
- **Cognitive layer**: retrieval mode, chunks, graph inference, confidence, and external vector stores.
- **Graph**: rendering, clustering, enrichment, semantic color, and online research controls.
- **Monitor**: operational limits, model calls, retries, dead letters, and service health.
- **Attachments**: size limits, OCR language, transcription executable/model, and extractor timeout.
- **Vault**: manage folders and physical vaults (create, rename, delete).

Settings are persisted by the authenticated local API; display preferences may also use browser
storage. Your notes remain in the vault.`,
  },
  {
    id: "operations",
    title: "Self-hosting operations",
    category: "Operations & Evidence",
    summary: "Day-2 operations: logs, updates, manifest-backed backups, schema migrations, and subpath hosting.",
    md: `## Self-hosting operations

- **Logs**: \`docker compose logs -f api web worker hipporag\`.
- **Status**: \`docker compose ps\`.
- **HippoRAG profile**: \`docker compose --profile cognitive-advanced up -d\`.
- **Updates**: pull the latest code, then rebuild/restart Docker Compose.
- **Backups**: create manifest-backed backups that include checksums and can validate before restore.
- **Restore**: use the authenticated maintenance flow; corrupted or path-traversing archives are rejected.
- **Migrations**: startup applies versioned schema migrations before serving workspace data.
- **Secrets**: keep \`BERRYBRAIN_SESSION_SECRET\`, \`BERRYBRAIN_API_TOKEN\`, and provider keys outside git.
- **TLS**: terminate HTTPS at your reverse proxy.
- **Subpath hosting**: set the Next public base path/asset prefix to \`/berrybrain\`.

Expose only the web entrypoint; keep the API internal.`,
  },
  {
    id: "evaluation",
    title: "Evaluation & benchmarking",
    category: "Operations & Evidence",
    summary: "How BerryBrain is evaluated across internal ablations, public multi-hop QA corpora, and lifecycle edit streams.",
    md: `## Evaluation & benchmarking

BerryBrain is evaluated through four complementary comparisons:

1. **Internal ablations** isolate lexical, dense, hybrid, graph, generation, Judge, and continuous-agent contributions under shared controls.
2. **External technical baselines** run independent BM25, dense cosine, reciprocal-rank hybrid, equal-budget controls, Cross-Encoder reranking, and HippoRAG 2 against the same corpus and qrels (including MuSiQue $n=600$ and 2WikiMultiHopQA $n=400$).
3. **Lifecycle edit-stream benchmarks** measure broken top-ten derivations, stale-knowledge suppression, and surviving-graph preservation under multi-step source edits and deletions.
4. **Historical regression & browser gates** repeat frozen S/M/L/XL workloads across revisions and declared hardware profiles.

The S/M/L/XL profiles cover HTTP, worker queue, on-disk graph/database, browser desktop/mobile,
retrieval quality, graph semantics, Judge calibration, reliability, and security. Query-level paired
effects use bootstrap confidence intervals. Each run retains revision and dirty state, environment,
seed, dataset checksum, configuration, raw observations, summary, and artifact checksums.

Maturity V3 reports Levels 0-5 per capability. Missing or stale evidence remains Level 0;
synthetic CI evidence cannot award independent or field-validation levels.`,
  },
  {
    id: "measured-performance",
    title: "Measured performance",
    category: "Operations & Evidence",
    summary: "HTTP throughput, worker queue latency, 10,000-node browser rendering, and Raspberry Pi 4 retrieval latency.",
    md: `## Measured performance

The latest S profile measures distributions rather than isolated best runs. HTTP reports request
rate, errors, and p50/p95/p99 latency. Worker evidence reports enqueue and drain rates, end-to-end
queue latency, completion, and duplicate claims. On-disk graph evidence records nodes, edges,
projection latency, payload, and traced memory. Browser evidence records authenticated desktop and
mobile navigation, LCP, CLS, long tasks, transfer bytes, heap, and application errors.

Latest executed S-profile engineering gate:

| Workload | Throughput | p50 | p95 | p99 | Failures |
| --- | ---: | ---: | ---: | ---: | ---: |
| HTTP, 100 requests, concurrency 10 | 76.12 req/s | 119.26 ms | 224.55 ms | 257.96 ms | 0 |
| Worker queue, 100 jobs | 11.92 jobs/s drain | 5,452.56 ms | 8,060.36 ms | 8,326.85 ms | 0 duplicate claims |
| On-disk graph, 500 nodes and 1,000 edges | - | 188.62 ms | 222.63 ms | - | Gate passed |
| Semantic retrieval, 45 queries | - | 32.56 ms | 64.33 ms | - | 0 unexpected zero results |

| Graph resource | Actual | Budget | Utilization |
| --- | ---: | ---: | ---: |
| Serialized payload | 864,092 B | 16,777,216 B | 5.15% |
| Peak traced memory | 3,933,306 B | 536,870,912 B | 0.73% |

Release-candidate browser regression executed against the local production image:

| Browser workload | Actual |
| --- | ---: |
| 10,000-node cold first visual | 1,745.35 ms |
| 10,000-node warm first visual | 593.25 ms |
| 10,000-node complete progressive load | 4,443.49 ms |
| 10,000-node interaction p95 | 33.60 ms |
| Used JavaScript heap | 23.10 MB |
| Maximum public-route wall time, 12 routes | 981.67 ms |
| Maximum authenticated-route wall time, 6 routes | 1,305.13 ms |
| Lazy Settings / Graph open | 145.85 / 674.66 ms |`,
  },
  {
    id: "rag-graph-quality",
    title: "RAG & graph quality",
    category: "Operations & Evidence",
    summary: "Empirical retrieval, 2×2 link-type matrix, generation coverage, and lifecycle repair results.",
    md: `## RAG & graph quality

Retrieval uses Recall@10, FullSupport@10, MRR@10, NDCG@10, negative rejection, stale-evidence rejection, citation
precision, claim faithfulness, and p50/p95/p99 latency.

### Key empirical findings (DOI: 10.5281/zenodo.24058185)

1. **Candidate-pool expansion + local Cross-Encoder reranking**: On MuSiQue ($n=600$) and 2WikiMultiHopQA ($n=400$), expanding the candidate pool across lexical, dense, and graph routes and reranking with INT8 ONNX \`cross-encoder/ms-marco-MiniLM-L-6-v2\` improves Recall@10 by **3.4–7.0 percentage points** over Hybrid-RRF.
2. **2×2 Cross-Corpus Link-Type Matrix**: Explicit title/entity links beat equal-budget Hybrid controls on both MuSiQue ($+0.018$ \`[0.007, 0.028]\` R@10) and preregistered 2WikiMultiHopQA ($+0.026$ \`[0.013, 0.043]\` R@10, $+0.040$ Full@10), and outperform OpenIE triples within the same corpus.
3. **Dependency-Propagating Lifecycle Repair**: In a 99-passage MuSiQue edit stream, enforcing multi-note insight support (\`MIN_INSIGHT_SUPPORT_NOTES = 2\`) and dependency-propagating provenance repair reduced broken top-ten derived items from **1.85 per probe** (under direct-provenance detachment) to **0.00 per probe**, while preserving **100.0%** (\`2,229/2,229\`) of the clean surviving graph $G_{\\text{clean}}(D')$.

Controlled internal fixture (44 queries per configuration, 220 observations):

| Executed configuration | Recall@10 | MRR | NDCG@10 | p95 |
| --- | ---: | ---: | ---: | ---: |
| A0 lexical only | 0.050 | 0.017 | 0.025 | 10.22 ms |
| A1 dense only | 0.500 | 0.500 | 0.500 | 10.85 ms |
| A2 standard hybrid | 0.500 | 0.500 | 0.500 | 23.38 ms |
| A3 graph lexical | 0.500 | 0.250 | 0.315 | 19.56 ms |
| A3 graph hybrid | 1.000 | 0.750 | 0.815 | 31.47 ms |`,
  },
  {
    id: "evaluation-reliability",
    title: "Reliability evidence",
    category: "Operations & Evidence",
    summary: "Deterministic fault-injection, transaction rollback, and security verification gates.",
    md: `## Reliability evidence

Deterministic gates cover job idempotency, lease ownership, retry, dead letter, cancellation, stale
pipeline supersession, graph transaction rollback, malformed model output, unavailable providers,
backup checksums, isolated restore, schema migration, unsafe archives, authorization, CSRF, and
secret handling. Failures remain observations; a benchmark does not rerun only failed cells until
they pass.

Release readiness is capped when data integrity, privacy, authorization, stale-evidence, or backup
gates fail. Long provider, process, network, disk, and soak experiments remain separate scheduled
evidence and must record recovery time and user-visible degradation.`,
  },
  {
    id: "maturity-v3",
    title: "Maturity V3",
    category: "Operations & Evidence",
    summary: "Evidence-graded maturity scale from Level 0 to Level 5.",
    md: `## Maturity V3

- **Level 0**: absent, contradicted, missing, or stale evidence.
- **Level 1**: implementation without verification.
- **Level 2**: current unit, integration, or deterministic regression evidence.
- **Level 3**: representative reproducible benchmark evidence.
- **Level 4**: independent comparison plus fault evidence.
- **Level 5**: approved longitudinal field or human-study evidence.

Every awarded level links to a current artifact and expiry. Synthetic evidence cannot award Levels
4-5. The report publishes minimum and median levels, never a misleading percentage or a “100%
mature” claim. Mandatory safety and integrity failures set readiness to blocked.`,
  },
  {
    id: "evaluation-reproducibility",
    title: "Reproducibility",
    category: "Operations & Evidence",
    summary: "Immutable result bundles, SHA-256 checksums, and public Zenodo archival (DOI: 10.5281/zenodo.24058185).",
    md: `## Reproducibility

Each run retains git revision and dirty state, Docker/image and runtime versions, hardware and
container limits, seed, dataset checksum, configuration, raw JSONL observations, aggregate summary,
and SHA-256 artifact checksums. Result directories are immutable; reruns receive new identifiers.

The complete research companion archive (frozen protocols, raw JSON reports, scripts, and SHA-256 manifests) is archived on Zenodo under [DOI 10.5281/zenodo.24058185](https://doi.org/10.5281/zenodo.24058185).`,
  },
  {
    id: "research-use",
    title: "Research use",
    category: "Operations & Evidence",
    summary: "Using BerryBrain for academic research in personal knowledge management and GraphRAG.",
    md: `## Research use

The architecture can be evaluated for ontology-aware graph-augmented retrieval, dependency-propagating lifecycle maintenance, and continuous
knowledge enrichment in a local-first personal knowledge system. Primary hypotheses, smallest effect of interest, exclusions, metrics, and statistical tests
should be preregistered before confirmatory collection.

Participant or private-vault data requires institutional ethics/LGPD approval or exemption,
informed consent, minimization, pseudonymization, retention/deletion rules, and incident handling.
The repository contains the protocol and public benchmark artifacts without fabricated participant or field results.`,
  },
  {
    id: "evaluation-limitations",
    title: "Evaluation limitations",
    category: "Operations & Evidence",
    summary: "Transparent scope boundaries across synthetic fixtures, public QA benchmarks, and hardware profiles.",
    md: `## Evaluation limitations

Controlled synthetic fixtures demonstrate production-path behavior and causal regressions; public multi-hop QA benchmarks (MuSiQue and 2WikiMultiHopQA) test static encyclopedic passages rather than longitudinal private note authoring. LLM judges can share model bias. Graph
density is not usefulness. Cloud latency varies by provider,
region, and time, and one local hardware profile (Raspberry Pi 4 Model B 8 GB) does not define universal capacity. Independent human calibration and longitudinal field studies remain open future work.`,
  },
  {
    id: "verification",
    title: "Verification & release status",
    category: "Operations & Evidence",
    summary: "Summary of automated engineering, retrieval, lifecycle, and accessibility gates.",
    md: `## Verification & release status

Summary of executed verification gates:

| Evidence | Executed sample | Result |
| --- | ---: | --- |
| Composed engineering gate | Retrieval, cognition, insight, Judge, graph, HTTP, worker, and faults | Passed, zero failed gates |
| MuSiQue & 2WikiMultiHopQA retrieval | 600 MuSiQue + 400 2Wiki queries (2×2 link-type matrix) | +3.4 to +7.0 pt R@10 from pool expansion + CE; preregistered 2Wiki title confirmation passed |
| 99-passage MuSiQue edit stream | 20 probes across 12 source edits/deletions | 0.00 broken top-10 derivations/probe; 100.0% (2,229/2,229) clean graph preserved |
| Judge reference regression | 100 evaluations; 30 synthetic labels; 0 human reviews | Weighted kappa 0.9801; synthetic regression verified |
| Fault injection | 3 isolated faults | 3/3 contained; prior state preserved; maximum 9.59 ms |
| Browser release gate | 50 Chromium tests, retries disabled | 50/50 passed; automated WCAG 2.2 A/AA checks passed |
| 10,000-node graph | Progressive canvas workload | 1,745.35 ms cold first visual; 4,443.49 ms complete; 33.60 ms interaction p95 |`,
  },
  {
    id: "troubleshooting",
    title: "Troubleshooting",
    category: "Operations & Evidence",
    summary: "Quick fixes for AI setup, stuck jobs, empty graphs, session cookies, and subpath assets.",
    md: `## Troubleshooting

**AI setup keeps reopening**  
Expected until you finish it. Complete the Local or Cloud configuration (or click **Auto Config**) and click Finish.

**Notes not processing**  
Open **Monitor / Jobs**; if jobs are stuck, use **Diagnostics** to recover them. Check the
worker container logs.

**Graph looks empty**  
Run **Recalculate connections** from the Home graph card, or **Scan vault** after adding
files.

**Self-hosted session errors**  
Clear cookies, ensure \`BERRYBRAIN_SESSION_SECRET\` is stable, and verify the proxy forwards cookies.

**Self-hosted setup says the instance is already configured**  
This is expected after the first local owner exists. Use the existing login or the headless
owner seed script for recovery.

**I forgot the owner password and email delivery is not configured**  
Run \`/app/scripts/seed_admin.py\` inside the API container as documented in **Account recovery
& deletion**. Do not delete the database merely to reset a password.

**The install-app option is missing**  
Use HTTPS or \`localhost\`, verify \`manifest.webmanifest\` and \`sw.js\` are reachable under the
same path prefix, then reload after the Service Worker activates.

**Static assets fail under /berrybrain**  
Verify \`NEXT_PUBLIC_BERRYBRAIN_BASE_PATH=/berrybrain\` and
\`NEXT_PUBLIC_BERRYBRAIN_ASSET_PREFIX=/berrybrain\` before building the web app.`,
  },
  {
    id: "glossary",
    title: "Glossary",
    category: "Overview & Architecture",
    summary: "Clear definitions of BerryBrain terms used across the interface and architecture docs.",
    md: `## Glossary

- **BerryBrain (Application):** The self-hosted web workspace built on the BerryBrain Architecture.
- **BerryBrain Architecture:** The five-rule design for keeping derived RAG indexes and graphs consistent with evolving source documents.
- **Vault:** A named directory on disk containing your Markdown notes and attachments.
- **Autopilot:** The recoverable background worker pipeline that parses, embeds, checks, and links notes.
- **Concept:** An extracted entity, topic, or abstract idea validated against ontology rules.
- **Node & Edge:** A typed item and directed predicate linking ideas and notes in the knowledge graph.
- **Insight:** A multi-note synthesis or gap backed by at least two surviving supporting notes.
- **Evidence Support:** The read-only mean and bounded interval over distinct recorded signals on derived items (not a probability of truth).
- **Stale Derivations:** Outdated chunks, embeddings, or graph triples left behind in conventional RAG systems after a source document is modified or deleted.`,
  },
];

const DOC_CATEGORIES: DocCategory[] = [
  "Overview & Architecture",
  "Implanting in Any RAG",
  "Using the Product",
  "Operations & Evidence",
];

function CodeBlockWithCopy({ children, className }: { children?: React.ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false);
  const rawText = String(children ?? "").replace(/\n$/, "");
  const isInline = !className && !rawText.includes("\n");

  if (isInline) {
    return <code className={className}>{children}</code>;
  }

  return (
    <div className="group relative my-3">
      <button
        type="button"
        onClick={() => {
          navigator.clipboard?.writeText(rawText);
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        }}
        aria-label="Copy code snippet"
        className="bb-action absolute right-2.5 top-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-muted opacity-90 hover:text-foreground"
      >
        {copied ? <Check className="size-3.5 text-accent" /> : <Copy className="size-3.5" />}
        {copied ? "Copied" : "Copy"}
      </button>
      <pre
        tabIndex={0}
        aria-label="Code example"
        className="overflow-x-auto rounded-lg border border-border bg-surface p-4 pr-20 text-xs leading-6 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

function DocsContent() {
  const [active, setActive] = useState(DOC_SECTIONS[0].id);
  const [tocOpen, setTocOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<"All" | DocCategory>("All");
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [faqCategory, setFaqCategory] = useState<"All" | FaqCategory>("All");

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return DOC_SECTIONS.filter((section) => {
      const matchesCat = selectedCategory === "All" || section.category === selectedCategory;
      if (!matchesCat) return false;
      if (!q) return true;
      return (
        section.title.toLowerCase().includes(q) ||
        section.summary.toLowerCase().includes(q) ||
        section.md.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, selectedCategory]);

  const filteredFaqItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return FAQ_ITEMS.filter((item) => {
      const matchesCat = faqCategory === "All" || item.category === faqCategory;
      if (!matchesCat) return false;
      if (!q) return true;
      return (
        item.q.toLowerCase().includes(q) ||
        item.a.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, faqCategory]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) setActive(entry.target.id);
        });
      },
      { rootMargin: "-96px 0px -70% 0px", threshold: 0 }
    );
    [...DOC_SECTIONS.map((s) => s.id), "faq"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, [filteredSections.length, filteredFaqItems.length]);

  const quickCards = [
    {
      title: "Product vs. Architecture",
      desc: "Understand how the BerryBrain workspace product relates to the portable RAG architecture.",
      href: "#product-vs-architecture",
      badge: "Start here",
      icon: Layers,
    },
    {
      title: "Implant in Any RAG Stack",
      desc: "Adopt the 5 Core Invariants in LangChain, LlamaIndex, pgvector, Qdrant, or custom RAG pipelines.",
      href: "#rag-blueprint",
      badge: "Portable RAG",
      icon: Cpu,
    },
    {
      title: "Headless REST API v1 & SDKs",
      desc: "Connect Python, Node.js/TypeScript, or Go backends via expiring ServiceBearer tokens.",
      href: "#api-integration",
      badge: "OpenAPI 3.1",
      icon: Terminal,
    },
    {
      title: "Self-Host the Product",
      desc: "Launch the complete BerryBrain workspace in 4 commands with 1-Click Auto Config AI.",
      href: "#quickstart",
      badge: "Docker Compose",
      icon: BookOpen,
    },
  ];

  return (
    <div className="mx-auto w-full max-w-7xl px-5 py-14 md:px-8 md:py-20">
          {/* Open Editorial Header */}
          <header className="border-b border-border pb-12">
            <div className="flex flex-wrap items-center gap-3">
              <span className="bb-landing-eyebrow inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-semibold">
                <Sparkles className="size-3.5 text-accent" />
                Documentation · v1.5.3
              </span>
              <a
                href="https://doi.org/10.5281/zenodo.24058185"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-mono text-xs text-muted underline-offset-4 hover:text-foreground hover:underline"
              >
                <ShieldCheck className="size-3.5 text-foreground" />
                Zenodo DOI: 10.5281/zenodo.24058185
              </a>
            </div>
            <h1 className="mt-5 text-4xl font-semibold tracking-tight sm:text-5xl">
              BerryBrain Documentation &amp; RAG Architecture Guide
            </h1>
            <p className="mt-4 max-w-3xl text-base leading-7 text-muted md:text-lg md:leading-8">
              Everything required to run BerryBrain as a self-hosted workspace or adopt its lifecycle and retrieval rules
              inside an existing RAG pipeline or agent service.
            </p>

            {/* 4-Column Quick Navigation Row */}
            <div className="mt-10 grid gap-5 border-t border-border/80 pt-8 sm:grid-cols-2 lg:grid-cols-4">
              {quickCards.map((card) => {
                const Icon = card.icon;
                return (
                  <a key={card.href} href={card.href} className="bb-card bb-card--interactive group block p-5">
                    <div className="flex items-center gap-2.5">
                      <Icon className="size-4 text-accent" />
                      <span className="font-mono text-xs text-muted">{card.badge}</span>
                    </div>
                    <div className="mt-2.5 text-base font-semibold text-foreground">{card.title}</div>
                    <p className="mt-1.5 text-sm leading-6 text-muted">{card.desc}</p>
                    <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-foreground">
                      Jump to section <ArrowRight className="size-3.5 text-accent" />
                    </div>
                  </a>
                );
              })}
            </div>

            <div className="mt-8 flex flex-wrap items-center justify-between gap-4 pt-2">
              <div className="flex flex-wrap gap-3">
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="bb-action bb-action--primary inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold"
                >
                  <GitBranch className="size-3.5" />
                  GitHub Repository
                </a>
                <a
                  href={appPath("/api/v1/docs")}
                  className="bb-action inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold"
                >
                  <Terminal className="size-3.5 text-accent" />
                  Interactive Swagger UI
                </a>
                <a
                  href={`${GITHUB_URL}/blob/main/docs/integrating-berrybrain-architecture.md`}
                  target="_blank"
                  rel="noreferrer"
                  className="bb-action inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold"
                >
                  Full RAG Blueprint Guide
                  <ExternalLink className="size-3.5 text-muted" />
                </a>
              </div>
              <a
                href="#faq"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground underline-offset-4 hover:underline"
              >
                <HelpCircle className="size-3.5 text-accent" />
                Jump to Frequently Asked Questions ↓
              </a>
            </div>
          </header>

          {/* Search & Category Filter Bar */}
          <div className="flex flex-col gap-4 border-b border-border py-5 md:flex-row md:items-center md:justify-between">
            <div className="relative max-w-xl flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search documentation (e.g., RAG, LangChain, Judge, HippoRAG, ServiceBearer, Ollama)..."
                aria-label="Filter documentation topics"
                className="w-full rounded-lg border border-border bg-panel py-2.5 pl-10 pr-4 text-sm text-foreground outline-none focus:border-accent"
              />
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter documentation by category">
              {(["All", ...DOC_CATEGORIES] as const).map((cat) => {
                const isSelected = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`bb-action px-3.5 py-2 text-xs font-semibold ${
                      isSelected ? "bb-action--primary" : "text-muted hover:text-foreground"
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-12 lg:grid lg:grid-cols-[260px_minmax(0,1fr)] lg:gap-12 xl:gap-16">
            <aside className="mb-10 lg:mb-0">
              <button
                className="mb-4 flex w-full items-center justify-between rounded-lg border border-border bg-panel px-4 py-3 text-sm font-medium text-foreground lg:hidden"
                onClick={() => setTocOpen(!tocOpen)}
                aria-expanded={tocOpen}
              >
                <span>Table of contents ({filteredSections.length})</span>
                <ChevronDown className={`size-4 shrink-0 transition-transform ${tocOpen ? "rotate-180" : ""}`} />
              </button>
              <nav
                aria-label="Documentation table of contents"
                className={`lg:sticky lg:top-24 lg:block lg:max-h-[78vh] lg:overflow-y-auto lg:pr-2 ${
                  tocOpen ? "block rounded-xl border border-border bg-panel p-4 lg:border-0 lg:bg-transparent lg:p-0" : "hidden"
                }`}
              >
                {DOC_CATEGORIES.map((category) => {
                  const items = filteredSections.filter((s) => s.category === category);
                  if (items.length === 0) return null;
                  return (
                    <div key={category} className="mb-7 last:mb-0">
                      <div className="text-[11px] font-semibold uppercase text-muted">{category}</div>
                      <ul className="relative mt-2.5 space-y-1.5 border-l-2 border-border text-xs">
                        {items.map((s) => {
                          const isCurrent = active === s.id;
                          return (
                            <li key={s.id} className="relative">
                              <span
                                aria-hidden="true"
                                className={`absolute -left-[5px] top-2.5 size-2 rounded-full border transition ${
                                  isCurrent ? "border-accent bg-accent" : "border-border bg-panel"
                                }`}
                              />
                              <a
                                href={`#${s.id}`}
                                onClick={() => setTocOpen(false)}
                                className={`-ml-0.5 block border-l-2 py-1.5 pl-4 transition ${
                                  isCurrent
                                    ? "border-accent font-semibold text-foreground"
                                    : "border-transparent text-muted hover:text-foreground"
                                }`}
                              >
                                {s.title}
                              </a>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  );
                })}
                {filteredFaqItems.length > 0 && (
                  <div className="mb-7 last:mb-0">
                    <div className="text-[11px] font-semibold uppercase text-muted">FAQ</div>
                    <ul className="relative mt-2.5 space-y-1.5 border-l-2 border-border text-xs">
                      <li className="relative">
                        <span
                          aria-hidden="true"
                          className={`absolute -left-[5px] top-2.5 size-2 rounded-full border transition ${
                            active === "faq" ? "border-accent bg-accent" : "border-border bg-panel"
                          }`}
                        />
                        <a
                          href="#faq"
                          onClick={() => setTocOpen(false)}
                          className={`-ml-0.5 block border-l-2 py-1.5 pl-4 transition ${
                            active === "faq"
                              ? "border-accent font-semibold text-foreground"
                              : "border-transparent text-muted hover:text-foreground"
                          }`}
                        >
                          Frequently asked questions
                        </a>
                      </li>
                    </ul>
                  </div>
                )}
              </nav>
            </aside>

            {/* Continuous Editorial Documentation Stream */}
            <div className="max-w-4xl divide-y divide-border">
              {filteredSections.length === 0 && filteredFaqItems.length === 0 ? (
                <div className="py-12">
                  <p className="text-lg font-semibold">No documentation sections matched &ldquo;{searchQuery}&rdquo;.</p>
                  <p className="mt-2 text-sm text-muted">
                    Try clearing the search box or switching the category filter back to <strong>All</strong>.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery("");
                      setSelectedCategory("All");
                      setFaqCategory("All");
                    }}
                    className="bb-action bb-action--primary mt-5 px-4 py-2 text-xs font-semibold"
                  >
                    Reset filters
                  </button>
                </div>
              ) : (
                <>
                  {filteredSections.map((s) => (
                    <section key={s.id} id={s.id} className="scroll-mt-28 py-14 first:pt-0">
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold uppercase tracking-wider text-muted">
                          {s.category}
                        </span>
                        <a
                          href={`#${s.id}`}
                          className="font-mono text-xs text-muted hover:text-foreground"
                          aria-label={`Anchor link for ${s.title}`}
                        >
                          #{s.id}
                        </a>
                      </div>
                      <p className="mb-6 border-l-2 border-accent pl-4 text-base leading-7 text-muted">
                        {s.summary}
                      </p>
                      <div className="prose bb-docs-prose max-w-none text-base leading-8">
                        <ReactMarkdown
                          remarkPlugins={[remarkGfm]}
                          components={{
                            pre: ({ children }) => <>{children}</>,
                            code: ({ className, children }) => (
                              <CodeBlockWithCopy className={className}>{children}</CodeBlockWithCopy>
                            ),
                          }}
                        >
                          {s.md}
                        </ReactMarkdown>
                      </div>
                    </section>
                  ))}

                  {filteredFaqItems.length > 0 && (
                    <section id="faq" className="scroll-mt-28 py-14">
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs font-semibold uppercase tracking-wider text-muted">
                          Help &amp; Architecture FAQ
                        </span>
                        <a
                          href="#faq"
                          className="font-mono text-xs text-muted hover:text-foreground"
                          aria-label="Anchor link for Frequently asked questions"
                        >
                          #faq
                        </a>
                      </div>
                      <h2 className="text-3xl font-semibold tracking-tight">Frequently asked questions</h2>
                      <p className="mt-3 max-w-2xl text-base leading-7 text-muted">
                        Answers about running BerryBrain as a local-first workspace and applying the BerryBrain
                        Architecture inside other RAG systems.
                      </p>
                      <div
                        className="mt-6 flex flex-wrap gap-2"
                        role="group"
                        aria-label="Filter frequently asked questions"
                      >
                        {(["All", "Architecture & RAG Integration", "Product & Self-Hosting", "AI, Skills & Privacy"] as const).map(
                          (cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => {
                                setFaqCategory(cat);
                                setOpenFaq(0);
                              }}
                              className={`bb-action px-3.5 py-2 text-xs font-semibold ${
                                faqCategory === cat ? "bb-action--primary" : "text-muted hover:text-foreground"
                              }`}
                            >
                              {cat}
                            </button>
                          )
                        )}
                      </div>

                      <div className="mt-6 divide-y divide-border border-t border-border">
                        {filteredFaqItems.map((item, i) => {
                          const isOpen = openFaq === i;
                          return (
                            <div key={item.q} className="py-5">
                              <button
                                type="button"
                                onClick={() => setOpenFaq(isOpen ? null : i)}
                                aria-expanded={isOpen}
                                className="flex w-full items-start justify-between gap-6 text-left text-foreground"
                              >
                                <div className="flex flex-col gap-1">
                                  <span className="font-mono text-xs uppercase text-muted">{item.category}</span>
                                  <span className="text-base font-semibold sm:text-lg">{item.q}</span>
                                </div>
                                <ChevronDown
                                  className={`mt-1 size-5 shrink-0 text-muted transition-transform ${
                                    isOpen ? "rotate-180 text-foreground" : ""
                                  }`}
                                />
                              </button>
                              {isOpen && (
                                <div className="animate-slide-up prose bb-docs-prose mt-3 max-w-none text-base leading-7 text-muted">
                                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.a}</ReactMarkdown>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
  );
}

export function DocsPage() {
  return (
    <PublicShell>
      <DocsContent />
    </PublicShell>
  );
}

type FaqCategory = "Product & Self-Hosting" | "Architecture & RAG Integration" | "AI, Skills & Privacy";
type FaqItem = { q: string; a: string; category: FaqCategory };

const FAQ_ITEMS: FaqItem[] = [
  {
    category: "Architecture & RAG Integration",
    q: "What is the difference between the BerryBrain app and the BerryBrain Architecture?",
    a: "The **BerryBrain Architecture** is a model-agnostic design for keeping derived indexes consistent as documents change, filtering extraction noise, and recording feedback without overwriting source files. **BerryBrain** is the self-hosted web application built on that pattern. You can use the workspace app directly or apply the same architecture inside your own RAG pipeline.",
  },
  {
    category: "Architecture & RAG Integration",
    q: "How can I apply the BerryBrain Architecture inside an existing project?",
    a: "There are three straightforward paths: (1) implement the **five core rules** directly in your existing RAG database (LangChain, LlamaIndex, pgvector, Qdrant, Chroma, or custom code) by separating source files from derived tables, gating admissions through ontology and Judge checks, detaching provenance by document revision on edits, keeping a scoped feedback ledger (`model_weights_updated=false`), and using two-tier Cross-Encoder retrieval; (2) run BerryBrain's `api` and `worker` containers via Docker Compose and connect using our Python (`examples/berrybrain_client.py`) or Node.js (`examples/berrybrain_client.mjs`) clients; or (3) load domain **Markdown Agent Skills** (`skills/*.md`) alongside the 1,576 included protocols.",
  },
  {
    category: "Product & Self-Hosting",
    q: "What is BerryBrain?",
    a: "A local-first knowledge workspace that connects Markdown notes, concepts, ontology graph edges, and AI-assisted insights while keeping the original file linked to every claim.",
  },
  {
    category: "AI, Skills & Privacy",
    q: "Is my data private?",
    a: "Yes. Notes stay as plain Markdown files inside your own physical vaults. External AI models, email delivery, and web enrichment run only when you configure and enable them.",
  },
  {
    category: "AI, Skills & Privacy",
    q: "Do I need a cloud AI provider to use it?",
    a: "No. During first-run setup you can configure either **Local (Ollama)** for offline processing with local ONNX retrieval, or a **Cloud (OpenAI-compatible)** provider.",
  },
  {
    category: "AI, Skills & Privacy",
    q: "What is Ollama and do I need it?",
    a: "Ollama runs language and embedding models on your own hardware. It is optional: pick **Local / Ollama** in Auto Config for offline runs, or choose **Cloud** for providers like NVIDIA NIM, OpenAI, DeepSeek, Groq, or OpenRouter.",
  },
  {
    category: "Architecture & RAG Integration",
    q: "How do notes connect, and what happens when I edit or delete a note?",
    a: "Background jobs extract entities, run ontology and Judge checks, and link shared concepts across notes. When you edit or delete a note, BerryBrain detaches that note's stale provenance, recalculates support from surviving notes, and removes orphaned single-source items without rebuilding valid shared knowledge.",
  },
  {
    category: "Product & Self-Hosting",
    q: "Is there a tour?",
    a: "Yes. A short guided tour opens on first launch, and you can reopen it anytime from the help button.",
  },
  {
    category: "Product & Self-Hosting",
    q: "How do I import existing notes?",
    a: "Place Markdown files inside your vault directory and run **Scan vault** from the command palette (**Ctrl+K**).",
  },
  {
    category: "Product & Self-Hosting",
    q: "Can I self-host?",
    a: "Yes. Start the stack with Docker Compose (`docker compose up -d`) and expose only the web or reverse-proxy entrypoint.",
  },
  {
    category: "AI, Skills & Privacy",
    q: "How do I manage data export or deletion?",
    a: "Because you host the instance, you control the vault folder, SQLite database, exports, and backups directly. Avoid placing keys, passwords, or private notes into public issue trackers.",
  },
  {
    category: "Product & Self-Hosting",
    q: "Which languages are supported?",
    a: "The UI labels and ontology predicates are in English, while your notes, extracted concepts, and quoted evidence keep their original language (Portuguese, English, Spanish, and others).",
  },
  {
    category: "Architecture & RAG Integration",
    q: "Is there an HTTP API?",
    a: "Yes. Both the web frontend and external integrations use `/api/v1`, documented with an OpenAPI schema (`/api/v1/openapi.json`), Swagger UI (`/api/v1/docs`), and expiring `ServiceBearer` tokens.",
  },
  {
    category: "AI, Skills & Privacy",
    q: "How do Auto Config and the 1,576 Agent Skills work?",
    a: "During AI setup, **Auto Config** tests your Ollama or Cloud endpoint across Main, Embeddings, Judge, and HippoRAG slots and saves verified models. Inside Ask, BerryBrain matches relevant **Markdown Agent Skills** (`GET /api/v1/ai/skills`) while keeping direct vault citations (`[Title](bbref:<id>)`) primary.",
  },
];

function FaqContent() {
  const [open, setOpen] = useState<number | null>(0);
  const [category, setCategory] = useState<"All" | FaqCategory>("All");

  const visibleItems = useMemo(
    () => (category === "All" ? FAQ_ITEMS : FAQ_ITEMS.filter((item) => item.category === category)),
    [category]
  );

  return (
    <div className="mx-auto w-full max-w-5xl px-5 py-14 md:px-8 md:py-20">
      <header className="border-b border-border pb-10">
        <span className="bb-landing-eyebrow inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-semibold">
          <HelpCircle className="size-3.5 text-accent" />
          Help &amp; Architecture FAQ
        </span>
        <h1 className="mt-5 text-4xl font-semibold tracking-tight sm:text-5xl">
          Frequently asked questions
        </h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-muted">
          Answers about running BerryBrain as a local-first workspace and applying the BerryBrain Architecture inside
          other RAG systems.
        </p>
        <div className="mt-7 flex flex-wrap gap-2">
          {(["All", "Architecture & RAG Integration", "Product & Self-Hosting", "AI, Skills & Privacy"] as const).map(
            (cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setCategory(cat);
                  setOpen(0);
                }}
                className={`bb-action px-3.5 py-2 text-xs font-semibold ${
                  category === cat ? "bb-action--primary" : "text-muted hover:text-foreground"
                }`}
              >
                {cat}
              </button>
            )
          )}
        </div>
      </header>

      <div className="divide-y divide-border border-b border-border">
        {visibleItems.map((item, i) => {
          const isOpen = open === i;
          return (
            <div key={item.q} className="py-6">
              <button
                onClick={() => setOpen(isOpen ? null : i)}
                aria-expanded={isOpen}
                className="flex w-full items-start justify-between gap-6 text-left text-foreground"
              >
                <div className="flex flex-col gap-1.5">
                  <span className="font-mono text-xs uppercase text-muted">{item.category}</span>
                  <span className="text-lg font-semibold">{item.q}</span>
                </div>
                <ChevronDown
                  className={`mt-1 size-5 shrink-0 text-muted transition-transform ${
                    isOpen ? "rotate-180 text-accent" : ""
                  }`}
                />
              </button>
              {isOpen && (
                <div className="animate-slide-up prose bb-docs-prose mt-4 max-w-none text-base leading-8 text-muted">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{item.a}</ReactMarkdown>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function FaqPage() {
  return (
    <PublicShell>
      <FaqContent />
    </PublicShell>
  );
}
