# BerryBrain Architecture

## Product vs. Architecture: A Portable RAG & Knowledge Governance Blueprint

**BerryBrain** is both:
1. **The BerryBrain Architecture** — a portable, model-agnostic knowledge-governance and retrieval architecture that can be implanted into **any RAG system, AI agent memory, or enterprise search pipeline** to eliminate stale ("zombie") derivations, filter unvalidated extraction noise, and keep derived knowledge consistent with evolving human sources.
2. **BerryBrain (The Product)** — the flagship, self-hosted personal knowledge workspace built directly on top of the BerryBrain Architecture.

## Integration boundary

The versioned HTTP API is the reusable boundary of this architecture. The Next.js
application is one client; external editors, study tools, RAG pipelines, and automations can use
the same note, retrieval, graph, and job workflows without importing the frontend
or writing SQLite directly. Or, if you already run your own vector/graph database (such as PostgreSQL + pgvector, Qdrant, Chroma, or LangChain/LlamaIndex), you can implant the architecture's five core invariants directly into your stack. See [Incorporating the BerryBrain Architecture into Any RAG System or Project](integrating-berrybrain-architecture.md),
the [API integration contract](api.md), live `/api/v1/openapi.json`, and the
zero-dependency reference clients in [`examples/`](../examples/README.md)
([Python](../examples/berrybrain_client.py) and [Node.js / ESM](../examples/berrybrain_client.mjs)).

Service credentials are independently issued and revocable, with explicit expiry.
They grant trusted application access to a shared workspace, not tenant isolation.
Owner-only configuration and recovery use browser-session/CSRF authorization.
Profiles are administrative metadata: `vault_subpath` currently neither creates
separate Markdown storage nor partitions graph, indexes, jobs, or permissions.
Named vaults created through an approved Ask plan are different: each has a
stable database identity and a physical Markdown directory under the canonical
root. Notes and their source graph nodes carry that identity. Named vaults
organize content but still share the installation's authorization, graph,
retrieval, worker queue, and backup boundary. The folder API protects their
registered directories from rename/delete; a manual filesystem rename needs
explicit reconciliation rather than silently reassigning identities.
The installation, not a profile, is the present isolation boundary. Flow history
and approved Ask plans have user ownership inside that shared workspace.
In Docker Compose, API and worker place the advisory vault lock in the shared
`/app/data/locks` volume through `BERRYBRAIN_VAULT_LOCK_DIR`. A lock in
`/app` would be private to each container and would not coordinate a backup,
restore, or write across services. Standalone installs without this setting
retain the lock beside the vault; independently deployed processes must use
the same shared lock directory and the same resolved vault path.
Note updates use a content-hash precondition; derived processing is asynchronous;
graph pagination carries a version so clients can detect inconsistent snapshots.
Public HTTP availability does not imply a fully typed SDK, fine-grained scopes,
high availability, or proof of answer correctness. Those limits are documented.

BerryBrain is a local-first knowledge system with four runtime services:

- `web`: Next.js user interface.
- `api`: FastAPI application, persistence, graph projection, search, and RAG orchestration.
- `worker`: asynchronous extraction, enrichment, insight, and maintenance jobs.
- `hipporag`: graph-aware retrieval sidecar.

## Data Ownership

Markdown files in the vault are user-owned canonical content. SQLite combines authoritative
operational control state (stable identities, provenance, feedback policies, settings, jobs, and
notifications) with generated metadata and graph records. Lexical/vector indexes, generated graph
artifacts, the HippoRAG projection, and caches are rebuildable; user decisions and operational
control state are not disposable projections. Generated fields never overwrite user-authored
content without an explicit write action.

## Graph Contract

Nodes use canonical English ontology types. Edges are directed, named relationships with validated
endpoint domains and ranges. Evidence support is system-calculated and read-only. The nominal 95%
bounded-signal interval is inspired by an empirical Bernstein radius; it is not a calibrated
probability of correctness. Provenance identifies supporting sources but does not by itself count
as an independent scored observation. See [Confidence Model](confidence-model.md).

### User-decision feedback

`GraphWriteService` is the mutation boundary for graph decisions. Confirm, ignore, correct,
restore, and delete actions write an append-oriented `graph_feedback` record keyed by canonical
artifact identity and source-note context. Generated upserts consult the latest active decision.
A negative decision quarantines a matching candidate instead of making it visible or available to
RAG. Matching accepts an exact source scope or an overlapping source scope so a regenerated
candidate cannot evade a deletion only because extraction later adds or removes one source.

This is online policy adaptation, not model-weight training. It changes artifact admission and
confidence provenance while preserving an auditable human decision.

### Node-deletion invalidation

Before deleting a non-note node, the API captures its incident edges, source notes, neighbors,
semantic cluster, dependent insight nodes/records, and indirect derived relationships that cite the
artifact. The transaction expires dependent insights, quarantines cited note-to-note relationships,
deletes graph projections, removes incident edges and owned semantic profiles/assignments, records
deletion feedback, and deletes the target. It then queues four observable repairs:

| Job | Scope |
| --- | --- |
| `UPDATE_GRAPH_STATS` | Aggregate graph health only |
| `UPDATE_GRAPH_CLUSTERS` | Former cluster neighborhood; never implicit full graph |
| `GENERATE_GRAPH_INSIGHTS` | Affected source notes and surviving neighborhood |
| `SYNC_HIPPORAG_GRAPH` | Canonical active graph projection |

The web client persists returned job IDs across navigation, shows a working/failure/completion
state, and performs a full graph reload when the bounded repair completes. Graph pages, deltas,
search, and retrieval expose only active, non-ignored artifacts.

## Judge Architecture

The Judge supports deterministic, single-model, and committee execution. Provider validation first
discovers the live model catalog, then sends bounded structured-response probes through the exact
provider route used at runtime. Only models that satisfy that contract can enter a default
committee. Catalog presence alone is insufficient because listed models can still return `404`,
time out, or reject the chat schema. The default roles are faithfulness, relevance, and
contradiction; source quality and ontology consistency are available for committees of four or
five. Every slot's provider, model, role, and focus is persisted and editable in Settings.

The active generator is excluded, as are model names that indicate embedding, reranking,
moderation, guard, speech, audio, or image capabilities. A committee requires at least two distinct
valid verdicts. Failed calls remain as provenance rows but are excluded from voting and score
aggregation. High-impact automatic `JUDGE_ARTIFACT` jobs use committee execution when configured;
otherwise the selected mode remains explicit and no hidden ensemble is invoked.

Cloud probes run with bounded parallelism and preserve provider order after capability ranking.
Local Ollama probes are sequential to avoid exhausting a workstation. The probe response is never
used as knowledge or calibration evidence; it establishes transport and schema compatibility only.

## Model Routing and Usage

Every model call has one ledger row (`model_invocations`) with provider, model, task, status and
the token counts of the provider response. The worker reports its own calls to the API. Prices are
owner settings applied when the report is read, so a corrected price also corrects past days.

An optional background slot routes the Judge and the background generation to an Ollama server.
It has no cloud fallback. Before it claims jobs, the worker checks the server and excludes the job
types that need it when it is off, so these jobs keep their attempts. Interactive Ask always uses
the main slot.

Before a Judge call, a rule rejects `shared concept` edges whose only evidence is a repeated
section title or a word found in at least half of the notes. The evaluation is stored with provider
`rule`, so it can be told apart from a model verdict.

The usage report splits calls and tokens between local and cloud models with the `remote` flag of
each ledger row. A search keeps the vector of a repeated query in memory for 15 minutes; the key is
a hash of the whole AI configuration and the query, so another model never reuses it.

## Agents and Live View

The eight agents are a reading of the job queue, not separate processes: each job type belongs to
one agent. `GET /agents/live` is the current snapshot, `GET /agents/runs` the recent runs in time
order, and `GET /agents/{id}` one agent with its queue, recent runs and the last 24 hours. The web
client reads the live snapshot once for every view on the page and polls it less often in
performance mode.

## Web Security Boundary

Pages of the web container are sent with `X-Frame-Options: DENY`, a `frame-ancestors 'none'`
policy, `nosniff`, a strict referrer policy and a permissions policy that allows only the
microphone. `/api` answers keep the headers of the API. The application containers run with
`no-new-privileges`; extractors also drop privileges and have limits on time, memory and file
size, and DOCX text is refused beyond 64 MB once unpacked.

## Runtime Contract

System UI, API messages, prompts, generated metadata, and generated answers are English. User input and quoted source excerpts retain their original language. Production runtime contains no seeded or mock records.

## Agent Runtime, Skills Library & 24h Continuous Enrichment

Worker heartbeats schedule due graph enrichment, insight and gap discovery, Judge evaluation,
24-hour web-grounded node verification (`RESEARCH_GRAPH`, `VALIDATE_GRAPH_NODE_WITH_WEB`,
`ENRICH_GRAPH_NODE`), and semantic clustering. Enrichment jobs capture the current evidence
fingerprint, discard stale or already-completed work before a model call, and apply a cooldown
after provider dead letters to prevent retry storms. External web verification attaches traceable
epistemic stances (`source_supports`, `source_expands`, `source_contradicts`) as untrusted
external evidence without overwriting canonical user Markdown.

BerryBrain v1.5 also includes a standardized library of **1,576 Markdown Agent Skills** under
[`skills/`](../skills/README.md) (15 priority-1 BerryBrain core skills, 177 scientific skills,
1,100 scientific reference modules, 265 Fabric cognitive patterns, and 19 Anthropic workflow
skills), exposed for inspection via `GET /api/v1/ai/skills`. When Ask or synthesis tasks match a
skill's YAML triggers and task types, the runtime applies its structural template under BerryBrain's
Mandatory Epistemic Protocol: canonical vault and admitted graph evidence always take precedence
over parametric model priors, and factual claims must cite `[Title](bbref:<evidenceId>)`.

First-run AI setup supports **1-Click Auto Config** alongside manual per-role configuration: the
backend probes available Local (Ollama) or Cloud OpenAI-compatible models, ranks capability-compatible
main, embedding, Judge, and HippoRAG slots, and streams real-time compatibility progress before
activating the configuration gate.

Semantic clustering uses node profiles, lexical evidence, and active validated edges. Global jobs
omit `scope_node_ids`; scoped jobs send an explicit list that expands to all current members of the
affected clusters. Cluster identity is reused by membership overlap so local changes do not rotate
colors unnecessarily. Weakly connected assignments are split, color and cluster state are committed
together, and the previous valid color remains visible while enrichment is pending.

## Incorporating BerryBrain Architecture into External Projects

External teams can adopt BerryBrain at three levels (documented in full in
[integrating-berrybrain-architecture.md](integrating-berrybrain-architecture.md)):

1. **Headless Cognitive Sidecar (`Docker Compose + REST API v1`)**: Run `api` + `worker` (+ optional
   `hipporag`) and connect external backends via expiring `ServiceBearer` tokens and the reference
   adapters in [`examples/`](../examples/README.md).
2. **Domain Skill Extension (`skills/*.md`)**: Drop custom YAML-frontmatter Markdown skills into
   `skills/` so domain-specific synthesis inherits vault-first citation enforcement automatically.
3. **5-Invariant Blueprint Adoption**: Replicate BerryBrain's five core invariants—(i) canonical
   sources vs. rebuildable projections, (ii) ontology + Judge admission gate with descriptive
   evidence-support intervals, (iii) dependency-propagating provenance invalidation on edits and
   deletions, (iv) append-only scoped reversible human feedback (`model_weights_updated=false`),
   and (v) corpus-aware two-tier retrieval (fast Hybrid-RRF lookup vs. candidate-pool expansion +
   Cross-Encoder reranking + explicit link traversal)—in any custom RAG or agent-memory stack.

## Feedback Adaptation Architecture

Knowledge-affecting user actions are written to an append-only learning-event ledger. Graph
decisions also maintain one active feedback policy per canonical artifact and source context. Ask,
graph inference, every Worker AI job, and Judge evaluation resolve the applicable policy from global
or overlapping source-note context. The newest scoped signal for an actor and target wins.

The policy is bounded and passed as untrusted data. It can suppress a rejected pattern, preserve a
correction, or provide annotation context, but cannot bypass evidence, ontology, or quality checks.
Model weights are not updated. This mechanism is policy adaptation with provenance and rollback,
not online fine-tuning. See [Feedback-Driven Learning](learning-and-feedback.md).

## Evaluation Architecture

Production runtime never imports benchmark fixtures. Executable runners live under
`apps/api/benchmarks`; declarations, schemas, dataset manifests, and workloads live under
`benchmarks`; immutable outputs live under `reports`. Every evidence bundle records revision, dirty
state, environment, seed, dataset checksum, configuration, raw observations, and file checksums.

HTTP middleware emits a safe correlation identifier and `Server-Timing`, then stores bounded
method/route latency and error aggregates. Routes are framework templates, not user-controlled URLs.
Prompts, note titles, note bodies, secrets, and tokens are prohibited from metric labels.

Maturity V3 consumes current artifacts rather than feature claims. Deterministic synthetic evidence
can award engineering evidence only; representative, independent, and field levels require their
respective real artifacts.

```mermaid
flowchart LR
  D[Verified datasets and qrels] --> R[Versioned runners]
  C[Shared experiment controls] --> R
  S[Isolated runtime services] --> R
  R --> O[Raw observations]
  O --> A[Statistical analysis]
  A --> E[Checksummed evidence bundle]
  E --> M[Maturity V3]
  E --> T[README, Docs, and evaluation reports]
```

## Active Specifications

- [Incorporating BerryBrain Architecture into External Projects](integrating-berrybrain-architecture.md)
- [REST API v1 Integration Contract](api.md)
- [Release 1.5.0 Notes](releases/v1.5.0.md)
- [Version 1.4.0](planning/v1-4-0.md)
- [Version 1.4.2 graph interaction and confidence](planning/v1-4-2-graph-interaction-confidence.md)
- [Version 1.4.3 Ask and agent workspace](planning/v1-4-3-ask-agent-workspace.md)
- [Version 1.4.7 graph feedback validation](planning/v1-4-7-graph-feedback-validation-plan.md)
- [Version 1.4.7 Judge and deletion invalidation](planning/v1-4-7-judge-committee-deletion-invalidation.md)
- [Version 1.4.8 whole-system coherence plan](planning/v1-4-8.md)
- [Feedback-driven learning](learning-and-feedback.md)
- [Graph ontology and visual semantics](ontology.md)
- [Security model](planning/SECURITY_MODEL.md)
- [Recovery](planning/RECOVERY.md)
