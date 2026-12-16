# Changelog

All notable BerryBrain changes are documented here.

## 1.6.1 - 2026-12-15

- Stop showing "Onboarding status could not be loaded" to accounts other than
  the owner. The first-run tour ends with the setup of the instance, which only
  the owner can do, so it no longer opens for them, and opened from the guide it
  just closes. In Settings they see the sections that change their own browser
  (Appearance, Performance mode, Font and Editor) with a note that the owner sets
  up the rest.
- Let several instances share one domain, each under its own path. The path the
  middleware serves comes from `NEXT_PUBLIC_BERRYBRAIN_BASE_PATH` instead of a
  fixed `/berrybrain`, and the web image takes `NEXT_PUBLIC_BERRYBRAIN_API_URL`
  at build time so that the browser calls the API of its own instance. The
  status check of dictation and the Vault diagnostics of the graph now use that
  address too, and the service worker registers under the configured path.
  Calls under the path may carry up to 36 MB, like the API.
- Add `BERRYBRAIN_AUTO_SIGN_IN_OWNER` for demonstration and test instances: a
  visitor without a session is signed in as the owner when the interface checks
  the session. It is refused in production. The web image now takes the name of
  the CSRF cookie at build time (`NEXT_PUBLIC_BERRYBRAIN_CSRF_COOKIE`), so that
  instances on one domain can each keep a session in the same browser.

## 1.6.0 - 2026-12-15

- Rebuild the landing page as seven screens that tell one story, from the first
  note to the answer with its sources. Each screen fills the window and has one
  idea. Dots show the position, and the page moves by itself until the reader
  scrolls, touches or types; a button starts or stops it. With reduced motion,
  nothing moves. The animations use the Motion library, and the Inter font of
  the brand is now part of the page.
- Show the berry of the logo, translucent, behind the public pages.
- Open the right page after the login. With a base path such as `/berrybrain`,
  the path was added twice and the result was "This page could not be found".
- Read the AI usage report with an index by date. On a hard disk with many
  recorded calls, the first report took more than 30 seconds.
- Give every page and dialog one design: the Inter typeface everywhere, larger
  text in sentence case, one main action on each screen, and the same buttons,
  fields, dialogs, skeletons, empty states and toasts.
- Add a performance mode in Settings for slower computers: Automatic, Always on
  or Off, for each device. It stops movement, blur and the continuous graph,
  draws still agents and reads the server less often.
- Give each agent a personality: the same berries, now with their own clothes,
  tools, gestures and movements. The agents also work in the sidebar, the vault
  tree, the editor, the graph, Ask, Activity and the empty states.
- Open the details of an agent with a click: what it does now and at which step,
  its queue, its last results, its failures and its models.
- Show the runs of all agents in parallel in the Monitor, drawn as a commit
  graph. A line follows a note from one agent to the next.
- Separate local and cloud models in AI usage, also in tokens, with bars
  stacked by day, and totals by task and by model.
- Rebuild Ask around one question field, a few suggestions that change, the
  conversation, and the sources beside the answer. The technical details stay
  closed until they are asked for.
- Find notes by title at once in the search (Ctrl+K); the text of the notes is
  searched after three letters.
- Ask "are you sure?" and "which name?" in dialogs of BerryBrain, not of the
  browser.
- Rebuild sign in, first setup and the account: Enter sends the form, the
  password can be shown, errors are marked in the form, and the account
  settings open in a dialog from the menu of the sidebar.
- Show a page with a berry when a page is missing or fails.
- Show the times of Activity and the Monitor in the time zone of the computer.
  Times of the server were shown as local times.
- Show the last overview of Home at once after a reload, and open the graph
  without moving it twice.
- Show a larger logo in the header of the public pages.
- Let agents without work and the berry of Home greet and then rest within five
  seconds; agents that work or wait keep moving. On a small computer, the idle
  Home kept the browser busy half of the time, and Settings opened 100 ms later
  than in 1.5.3.
- Send security headers with every page: no other site can show BerryBrain in
  a frame (clickjacking), files keep their type, and only the microphone may be
  used. The containers of BerryBrain cannot gain privileges.
- Refuse a DOCX whose text unpacks to more than 64 MB. A small file could
  unpack to gigabytes and stop the server.
- Index the connections of each note, unread notifications and the status of
  insights. Opening a note or deleting one read the whole table.
- Keep the vector of a repeated search for 15 minutes, so the embedding model
  is not called again for the same words.
- Log a failed web research source instead of hiding the failure.
- Remove the password recovery screens of the login page, which no link
  opened: the owner password is reset on the server. The Login page, the README
  and the documentation now say so.
- Remove code that nothing used, in the interface and in the API.

## 1.5.3 - 2026-12-14

### AI cost

- Record the tokens that the provider reports for every model call of the API
  and the worker, instead of a size in characters. Monitor > AI usage shows
  them per day, task and model. The cost uses the prices that the owner enters;
  a call without a token count or a price is shown as unknown, not as zero.
- Send the Judge only the fields, sources and feedback that concern the
  artifact. One stored feedback record no longer fills most of every request.
- Reject without a model a `shared concept` edge whose only support is a
  repeated section title or words present in most notes.

### Local models

- Choose a local Ollama model for background work (concepts, connections,
  insights and the Judge) while the main model answers Ask. Background work
  never falls back to the cloud: it waits in the queue while Ollama is off.
- Set the context size of Ollama and refuse a prompt that does not fit. Before,
  Ollama cut it without any warning.
- Read the JSON of a local answer in the worker: the jobs received plain text
  and failed.
- Wait longer for a local answer, run one local job at a time, and do not start
  again an answer that timed out. Turn off reasoning text, which used the space
  of the answer.
- Apply a new AI configuration to the next job. For up to a minute after the
  setup, the worker used the old one, and the first notes failed for good.
  Jobs that need AI now wait until the setup is complete.
- Try again when a model answers without the required fields. The job used to
  stop and blame the note. Ignore the example names of the prompt, which small
  models copy.
- Use the model chosen in Settings, not the one of an old environment file, and
  let the owner set the Ollama address.

### Interface

- Show the agents at work on the dashboard and in Monitor: one small pixel
  sprite per agent, with its current job, note and model also as text. A sprite
  moves only while a real job runs, and respects the reduced-motion setting.
- Redraw the graph: groups keep apart, labels do not overlap, lines are calmer,
  and colours follow the theme. Add zoom and fit buttons.
- Reorganize the dashboard and Monitor: items that need attention come first,
  numbers are formatted, and job names are in plain words.
- The "jobs failed" alert counts only the last seven days.
- Fix colours that ignored the theme, the logo in the dark theme, and keyboard
  focus in the Monitor, Settings and AI setup windows.
- Download the Markdown and formula reader only when there is an answer to show,
  not with the graph.
- On a phone, the workspace navigation is at the bottom of the screen.

## 1.5.2 - 2026-12-13

### Notes and links

- Renaming or moving a note also updates its title heading and every
  `[[link]]` by title, slug or path, reading the linking notes from disk so that
  external edits are no longer overwritten. An ambiguous name is left alone.
- One file that is not UTF-8 no longer stops the Vault scan: it is skipped,
  logged and reported as `unreadable`.

### Derived graph and insights

- Keep user decisions across graph rebuilds: confirmed edges stay confirmed,
  ignored note connections stay ignored and a corrected edge type is respected.
- Retire a backlink when the link is removed from the note.
- Cite every note that mentions both concepts in a shared-context edge, and drop
  the titles of deleted notes from its evidence.
- Keep one insight per finding when its number of notes changes, merge the
  duplicates left by older versions, and retire an insight when the notes it
  cites are deleted or no longer contain its evidence.
- Require two notes for imported insights that relate several notes.
- Do not evaluate the same content with the Judge on every heartbeat.
- Evaluate again the artifacts whose stored verdict is not a valid one, left by
  versions that accepted any text from the model.
- Share one job when two requests create it at the same time, instead of failing
  one of them (seen as a 500 error on the worker heartbeat).
- Fix note creation from an insight, which always failed.
- Do not turn Portuguese sentence openers and month names into concepts.

### Search and Ask

- Fix the inverted relevance order of text search, ignore diacritics, and reach
  chunks of older notes in large Vaults.
- Compare only vectors of the same embedding model, list each note once, and
  fix the similar-notes route for notes with several chunks.
- Do not compute embeddings that the local vector store would discard.
- Activate an Agent Skill only on a real request for it.

### Security and operation

- Identify clients by the address added by the trusted proxy
  (`BERRYBRAIN_TRUSTED_PROXY_HOPS`) instead of one that the client can choose.
- Refuse every example value of the API token and session secret in production.
- Wrong passwords block the address that sent them, not the account: a stranger
  can no longer end open sessions. A browser that has already logged in has its
  own count, so it is not blocked by others behind the same proxy. Guessing from
  many addresses has a limit per account.
- Refuse to store provider keys without `BERRYBRAIN_SESSION_SECRET` instead of
  using a key written in the source code.
- Install exact Python versions (`constraints.txt`) in the images and in CI, and
  use fixed versions of the optional service images.
- Keep the Chroma index when its container is recreated (the volume was mounted
  on an unused path), and fix the Qdrant and Chroma health checks.
- Record the sources and licences of the adapted Agent Skills.
- Raise the default request limit to 36 MiB so a 25 MB attachment fits.
- Update `next`, `dompurify` and `pypdf`, and remove the unused `framer-motion`.

## 1.5.1 - 2026-11-16

- Enforce two-note minimum-support invariant (`MIN_INSIGHT_SUPPORT_NOTES = 2`)
  when pruning stale cross-note `InsightRecord` items during
  `expand_knowledge_graph` (`apps/api/src/berrybrain_api/graph_expansion.py`,
  `apps/api/tests/test_insight_minimum_support.py`).
- Bundle article benchmark scripts and hash-committed evaluation protocols under
  `apps/api/benchmarks/reproduction/` (`FROZEN_PROTOCOL_HASHES_2026-11-13.txt`).
- Synchronize `CITATION.cff` to release `1.5.1` and DOI `10.5281/zenodo.24058185`.


## 1.5.0 - 2026-11-01

- Add first-class Vault entities (`vaults` table, schema migrations 15–25) with
  `All Vaults` workspace selector, vault-scoped filtering across Notes, Graph,
  Home, Ask, Activity, and Monitor, sidebar Vault/Note sort order toggle
  (`Recent` vs. `A–Z`), non-destructive `Legacy / Unassigned` fallback, and
  manual/AI vault assignment.
- Add 1-click **Auto Config** in AI Setup with live step-by-step compatibility
  test progress bar, automatic capability-aware slot resolution for Local
  (Ollama) and Cloud OpenAI-compatible providers, and resilient rate-limit
  handling.
- Add standardized library of **1,576 Markdown Agent Skills** (`skills/`,
  `GET /api/v1/ai/skills`) combining 15 priority-1 BerryBrain core skills,
  177 scientific skills, 1,100 scientific reference modules, 265 Fabric
  cognitive patterns, and 19 Anthropic workflow skills under BerryBrain's
  vault-first epistemic citation contract.
- Add typed Ask references (`@note`, `@folder`, `@vault`, `@node`) with composer
  autocomplete, automatic title/path disambiguation in the question body, scoped
  retrieval filters, and `Focus in Graph` (`/brain?graph=open&focusNode=<id>`)
  that centers and selects the referenced node on the visual canvas.
- Add supervised Ask Action Plans (`create_note`, `create_vault_and_note`,
  `enrich_note`) with exact Markdown preview, full-plan approval (`approve_full`),
  step-by-step approval (`ask_for_approval`: `create_vault` then `create_note`
  with empty-vault compensation on cancellation), individual and bulk deletion
  of unreviewed drafts in **Saved drafts awaiting review**
  (`DELETE /api/v1/ask/action-plans/{id}/draft`), audit trail in
  `automation_logs`, and Editor Ask context scope (`selected_block`,
  `current_section`, `entire_note`) with line-level diff preview before applying
  changes.
- Add 24-hour continuous Enrich AI web-source validation
  (`VALIDATE_GRAPH_NODE_WITH_WEB`, `POST /api/v1/graph/nodes/{id}/validate-web`)
  recording traceable external stances (`source_supports`, `source_expands`,
  `source_contradicts`) without overwriting canonical user Markdown.
- Add interactive Markdown tasks in Note Preview and Split Mode that toggle the
  underlying `- [ ]` / `- [x]` source line with conflict protection when unsaved
  editor changes exist, plus deterministic folder move synchronization (`PUT /notes/{path}/move`).
- Add structured user profile context (`display_name`, `role_or_field`,
  `primary_goals`, `preferred_language`, `study_style`, `response_preferences`,
  `ai_personalization_enabled`) injected only as bounded untrusted preferences
  that never override canonical note evidence.
- Add external architecture integration documentation
  (`docs/integrating-berrybrain-architecture.md`, `docs/releases/v1.5.0.md`),
  zero-dependency Node.js/ESM reference client (`examples/berrybrain_client.mjs`),
  upgraded Python reference client (`examples/berrybrain_client.py`), and
  updated Landing Page, `/docs`, `/faq`, and in-app Guide.
- Add operational notifications and Activity timeline filters by category,
  severity, and vault, plus interactive graph canvas layout refinements and
  bounded polling safeguards.
- Preserve all existing notes, graph artifacts, service tokens, and user data
  across schema migrations 14 → 25.

## 1.4.14 - 2026-10-13

- Replace interval-midpoint confidence with the mean of recorded support signals;
  preserve descriptive uncertainty separately, without claiming truth probability.
- Connect Judge outcomes to evidence support; compute internal scores from the
  validated five-criterion rubric and version its prompt as v3. Retries replace
  the current evaluation instead of manufacturing independent observations.
- Preserve genuine zero scores, reject invalid inputs, and distinguish unavailable
  measurements from queued processing and legacy values needing recalculation.
- Store auditable raw observations; recover semantic signals only from matching
  versioned source fingerprints. Preserve canonical source evidence on enrichment.
- Fix percentage scaling and exclude unavailable/legacy estimates from Home means.
  Document reusable API contracts and bounded historical repair. No new research
  experiments, schema migration, provider changes or bulk inference.
- Cancel automatic camera fitting when a graph-node drag starts, so late layout
  updates do not reframe a manually positioned node.

## 1.4.13 - 2026-10-12

- Add bounded exhausted-job recovery with durable cooldowns, source/version
  validation, permanent-error guards and scope-aware maintenance supersession.
  Preserve job identity, attempt history and errors; never bulk-replay backlog.
- Count all unread notifications via a lightweight summary endpoint; opening
  Alerts no longer dismisses the badge. Document public API additions.
- Highlight manually created insights once when first displayed in the graph;
  preserve ontology shapes/colors and respect reduced-motion preferences.
- Compact Home operations and add accessible SVG charts from actual note,
  knowledge and job-state counts without additional chart dependencies.
- Correct Activity labels and local graph-statistics timeout guidance. Preserve
  provider error classification through wrapped HTTP failures.
- Give heavy graph requests explicit timeouts within bounded job deadlines;
  close expired-lease attempt records so diagnostics do not remain unfinished.
- Add isolated regression coverage without a schema migration.

## 1.4.12 - 2026-10-10

- Add opt-in compact graph edge pages; omit audit blobs from visual reads while
  preserving the default full API contract, topology and confidence bounds.
- Cancel abandoned graph reads, fetch metadata concurrently, reduce page size
  and avoid redundant visual-index reconstruction.
- Pause editor, graph and sidebar polling in hidden tabs; serialize periodic
  requests with timeouts and ignore late results after navigation.
- Project lightweight pipeline identity/status fields and exclude unrelated
  maintenance before sampling note progress.
- Remove repeated legacy JSON joins from note assimilation and select insight
  IDs before loading full Home records. No schema migration or model changes.
- Add API/browser/polling regression coverage and operational measurements
  explicitly separated from research benchmarks.

## 1.4.11 - 2026-10-08

- Load Activity, Home and Monitor independently with bounded requests; compact,
  ID-paginated event history and global failed/dead-letter job counts.
- Add private JSON log export in Settings and observed model-unavailability
  notifications without inference probes or automatic model replacement.
- Keep workspace navigation across Ask, Activity and notes; use Ask suggestion
  cards and avoid downloading the full graph on Ask.
- Preserve dragged graph positions, keep one hover tooltip, reduce layout work,
  and expose partial-load failures without discarding available nodes.
- Render note Mermaid diagrams and LaTeX with strict/inert rendering; disable
  microphone input on insecure HTTP. Require patched KaTeX throughout the tree.
- Preserve schema 14 and all user data.

## 1.4.10 - 2026-10-07

- Include the product/API changes prepared for 1.4.9 without changing the
  existing research evidence.
- Require source-map-js >= 1.2.2 for GHSA-68fv-2mgg-jv7q; retain the corrected
  Next.js, Sharp and AnyIO dependency requirements.
- Preserve the existing 1.4.9 tag. Its release pipeline was cancelled before
  publication after the additional audit finding; 1.4.10 is the successor.
- Keep schema 14, existing service-token digests and Markdown/SQLite data intact.

## 1.4.9 - 2026-10-03

### Added

- External REST API guide, independent Python client, service-token issuance,
  discovery and versioned OpenAPI/Swagger routes with explicit authentication.
- Isolated product-check runner and CI workflow.
- OpenCode Zen capability-aware setup, independent provider configuration for
  generation and embeddings, grounded study-guide answers, and Markdown rendering.
- Smaller graph nodes with ontology shapes retained, contextual labels, visible
  edges and interactive movement improvements.
- Non-destructive schema migration 14: indexes for job history, queue counts
  and attempt diagnostics. Existing jobs, notes and evidence are preserved.

### Fixed

- Home no longer reads every historical job payload. Lifetime totals remain exact
  SQL aggregates; recent completions are limited to eight, and ETA uses at most
  200 recent successful durations per active job type (not a scientific benchmark).
- Home includes dead letters in failure counts and cancellation requests in active
  work. Connection counts no longer mix today's legacy links with graph totals.
- Queue health respects renewed leases, detects expired leases even on recently
  started jobs, and applies the advertised 30-minute pending threshold.
- Assimilation resolves renamed notes by stable database identity and current
  content hash, with guarded compatibility for legacy JSON payloads.
- Targeted administrator tool reconciles legacy pending jobs with exhausted
  attempts. Dry-run is the default; applying preserves history and adds an audit
  event without retrying work or calling a model.
- Exact public-route allowlist, real streamed body-size limits, redacted validation
  errors, locked-user session rejection, and no reactivation of expired tokens.
- Require patched AnyIO, harden folder path containment, preserve token-digest
  compatibility through the explicit HMAC API, and escape Markdown backslashes.
- Automatic note organization preserves identity and attachments; graph/search
  responses respect artifact admission, and transient lease-renewal errors retry.

### Limits

- This is a product maintenance release, not proof of bug-free operation or a new
  academic evaluation. API consumers still share a trusted workspace; per-token
  scopes and per-vault isolation remain pending. Host Docker/cgroup limitations
  are tracked separately from application fixes.

## 1.4.8 - 2026-08-14

### Added

- Formal BerryBrain ontology application profile with stable UUID/IRI identity, Turtle vocabulary,
  SHACL shapes, JSON-LD/Turtle export, class/predicate validation, and round-trip contract tests.
- Canonical artifact state policy for accepted, provisional, rejected, quarantined, archived,
  stale, and deleted knowledge across graph, Ask, retrieval, clusters, insights, and agents.
- Append-only learning-event ledger and context-scoped feedback policy consumed by Ask, every
  Worker AI job, graph inference, subagents, and Judges.
- Typed Settings registry, active-provider capability health, stale model-invocation recovery, and
  explicit feedback-learning telemetry in Monitor.
- Verified BEIR SciFact BM25 baseline context with upstream checksum, 5,183 documents, 300 queries,
  339 qrels, and machine-readable evidence.
- Ontology, feedback-learning, benchmark, limitation, dataset, and reproducibility
  documentation for the v1.4.8 evidence boundary.

### Changed

- User note, graph, insight, and Ask decisions now produce bounded provenance-aware signals. The
  newest applicable actor/target signal wins only in global or overlapping source-note context.
- Agents and Judges receive feedback as untrusted policy data; positive feedback cannot bypass
  source evidence, ontology constraints, or quality gates, and model weights are not silently
  updated.
- Confidence uses bounded evidence signals and empirical-Bernstein intervals; user-editable
  confidence remains prohibited.
- Default graph responses expose accepted knowledge only, while the Graph workbench can explicitly
  request provisional artifacts.
- Provider health now represents the active local or cloud provider instead of treating cloud mode
  as automatically healthy or exposing an Ollama-specific status.
- Home and Graph processing ETAs use observed p50/p95 history and reject inconsistent legacy ranges.
- Public benchmark claims now distinguish controlled regression, public baseline context, human
  calibration, and field evidence.

### Fixed

- Global cluster jobs no longer serialize a missing scope as an explicit empty scope.
- Semantic enrichment preserves the last valid context color until reclustering completes.
- Scoped reclustering expands to all current members of affected clusters and keeps cluster status,
  color, and current membership counts synchronized.
- Validated graph edges now contribute to cluster similarity, while weakly connected nodes are no
  longer forced into the same color context.
- Deleting a concept immediately quarantines indirect note relationships that cite it, and durable
  feedback prevents the concept and relation from being regenerated in the same source context.
- Shared-concept recalculation replaces obsolete evidence instead of accumulating removed concepts.
- Graph and Ask feedback now carry source-note provenance, so decisions do not leak into unrelated
  contexts and later corrections supersede earlier signals deterministically.
- Note creation, material edit, rename, move, and deletion now preserve stable identity while
  emitting lifecycle learning events and repairing affected graph provenance.
- The Judge regression report no longer misclassifies 30 synthetic reference labels as human
  reviews or claims statistical calibration.
- Graph E2E fixtures now match explicit provisional-query semantics, and onboarding completion is
  available through the typed Settings registry.
- Active-provider health and learning-loop telemetry render truthfully in observability views.

## 1.4.7 - 2026-08-13

### Added

- Durable context-scoped graph feedback for confirmation, rejection, correction, restoration, and
  deletion decisions.
- Provider-aware Judge defaults with three independent roles, editable committee size from two to
  five, editable model, role, and focus assignments in Settings, and exact structured-response
  compatibility probes before a model can join the committee.
- Incident-subgraph deletion impact analysis, dependent-insight invalidation, scoped reclustering,
  scoped insight regeneration, retrieval synchronization, and visible browser progress.

### Changed

- Automatic high-impact Judge jobs use committee mode when at least two valid, distinct,
  non-generator models are configured.
- Failed committee calls remain in the audit ledger but are excluded from consensus and score.
- Graph delta, search, and retrieval paths exclude ignored or quarantined artifacts.
- Insight projection updates only newly synchronized records instead of expanding the whole graph.
- HippoRAG API and cognitive-query clients resolve the prefixed Compose URL and service token from
  the validated runtime settings contract.

### Fixed

- Deleted generated nodes no longer return after refresh or graph expansion in the same or an
  overlapping source context.
- Deleting a node now expires incident and same-context insights instead of leaving stale claims.
- An explicit empty cluster-recalculation scope no longer falls back to a full-graph recluster.
- Navigation boilerplate such as `Skip to content` no longer becomes a cross-domain concept.
- Light semantic-cluster fills no longer render unreadable white node labels.
- Provider catalog entries that return `404`, time out, or violate the Judge JSON contract can no
  longer be assigned as working default judges.

## 1.4.6 - 2026-08-13

### Changed

- Autopilot uses an indeterminate state while continuous cognitive maintenance is active and
  reports an ETA derived from observed per-job durations.
- The ETA includes Judge and enrichment work that continuous monitoring has identified but has not
  yet materialized into the bounded active queue.

### Fixed

- Removed the misleading historical completion ratio that could leave Autopilot at 98% even after
  every note pipeline had completed.
- Autopilot now reaches 100% only when the finite maintenance backlog is empty.
- Recovered an orphaned Judge lease after API connectivity was interrupted during a service restart.

## 1.4.5 - 2026-08-13

### Added

- Immediate canonical note-node materialization and history-derived pipeline ETA/readiness fields.
- Full Markdown command surface with controlled history, find/replace, document metrics, list
  continuation, indentation, attachments, wrapping, and focus mode.
- Grounded Ask question expansion from live node, evidence, context, and uncertainty dimensions.
- Stable semantic-node reconciliation across repeated graph expansions.

### Changed

- Cloud and Local execution are strict alternatives; AI activity records the resolved provider and
  model without an Ollama-only label.
- Graph navigation groups view, layout, filters, knowledge operations, Research Gaps, and legend.
- Node access uses only the dedicated detail page; the obsolete editable-confidence drawer is gone.
- Home operations use stable equal-height tracks and the documented flat BerryBrain token system.
- NVIDIA NIM embeddings send explicit asymmetric `query` or `passage` input types.
- Confidence point estimates use Jeffreys smoothing with persisted 95% Wilson intervals.
- Automatic insight generation runs after note changes and on the configured monitoring cadence.

### Fixed

- Saved notes appear in Graph immediately while semantic derivation continues in the background.
- Invalid generated candidates are quarantined individually instead of aborting valid graph work.
- Meaningful edits detach stale provenance and recalculate derived confidence; whitespace-only edits
  preserve knowledge; moves keep identity; deletion cleans note-owned data and repairs shared graph
  provenance before scheduling graph, insight, cluster, statistics, and HippoRAG maintenance.
- Node detail return routes restore Graph state or open Home without duplicate navigation controls.
- Missing or version-stale enrichment and Judge work becomes superseded instead of dead-lettered.
- Semantic values from one metadata record remain distinct nodes instead of overwriting one ID.
- Repeated no-op graph expansion and enrichment preserve artifact versions.
- AI insight note paths and titles resolve to durable source-note IDs before graph materialization.
- Ask provider failures render as retryable operational states instead of BerryBrain answers;
  failed requests offer Retry and Settings actions and do not persist assistant knowledge.

## 1.4.4 - 2026-08-12

### Added

- Versioned benchmark evidence manifests, raw observations, checksums, schemas, and scale profiles.
- Executed retrieval ablations, independent retrieval baselines, HTTP/worker/on-disk graph/browser
  runners, instrumentation overhead analysis, and a composed evaluation runner.
- Evidence-based Maturity V3, dataset registry, evaluation methodology, reproducibility protocol,
  limitations, analysis tables, chart specifications, and documentation freshness checks.
- Privacy-safe API request correlation, `Server-Timing`, and bounded route performance aggregates.

### Changed

- Retrieval quality is computed from real executed queries and qrels rather than assigned outcomes.
- Authenticated Brain and Ask startup avoids a redundant setup-status request in the normal path.
- README and public Docs use current exploratory evidence and explicitly separate regression,
  independent-comparison, and human-study claims.
- The minimum `pypdf` version is now 6.15.0, resolving PYSEC-2026-3655 and PYSEC-2026-3656.

### Evidence boundary

- Public datasets, independent replication, ethics approval, participant studies, and longitudinal
  field evidence remain external requirements; no result is fabricated for those layers.

## 1.4.3 - 2026-08-11

### Added

- Dedicated Ask workspace with voice input, Flow history, Graph/Home navigation, an
  evidence-derived question queue, and a graph-backed topic cloud.
- Non-blocking Ask suggestions: live graph questions render immediately while AI generation runs
  in the background, validates node references, and caches richer suggestions per graph version.
- Automatic worker-heartbeat monitor for enrichment, insight and gap discovery, Judge, and clusters.
- Graph node deletion with automatic statistics and cluster recalculation.
- Persistent notifications for insight proposals and jobs that exhaust their retry budget.

### Changed

- Insights are graph-first proposals with accept/reject actions on the node page.
- AI enrichment is an internal always-active process; manual controls were removed.
- Graph gap research stays explicit and external content remains untrusted until confirmed.
- Ask Flow is the multi-turn memory layer for grounded follow-up questions.

### Removed

- Review Today UI, API routes, worker handler, jobs, and tests.
- Separate Insights page and Home insight cards.

### Fixed

- Notification UI now reads persistent records, marks them read, and follows valid routes.
- Node deletion schedules the recalculation required by changed graph topology.
- Automatic enrichment now carries a live evidence fingerprint, skips stale or duplicate jobs,
  returns invalid semantic contracts as `422`, and cools down after provider dead letters.

## 1.4.2 - 2026-08-11

### Added

- Live microphone waveform and explicit browser speech-recognition failure states in every Ask entry point.
- Rich graph hover summaries with semantic context, calculated confidence, provenance, path, and directed relationships.
- Persisted 95% confidence intervals for concepts, legacy note connections, and graph inferences.
- Schema migration v10 and idempotent runtime backfill for remaining knowledge-confidence records.

### Changed

- Node labels now adapt bounded geometry to content, wrap to three lines, and truncate at 58 characters.
- Dragging pins a node without opening it; a click runs the camera zoom before node-page navigation.
- Node navigation now exposes distinct **Back to Home** and **Back to graph** routes.
- Merged graph artifacts recalculate confidence from consolidated evidence instead of retaining the largest old score.
- Deterministic extraction fallbacks derive confidence from source occurrences and Wilson bounds.
- Graphs with 8,000 or more nodes use a deterministic progressive layout; active camera gestures
  transform the canvas bitmap and redraw crisply after idle.
- Semantic clustering v5 publishes neutral, grammatical fallback labels without exposing legacy
  profile prose.

### Fixed

- Restored microphone activation by preserving the browser user gesture during recognition startup.
- Corrected graph-edge confidence scale in deterministic graph answers.
- Newly created AI edges now always queue Judge evaluation.
- Removed remaining non-English fixture text and production self-check knowledge payloads.
- Removed extreme-graph force-simulation contention; repeated 10,000-node interaction p95 is
  `33-40 ms`.

## 1.4.1 - 2026-08-11

### Added

- Internal graph ontology mapped to SKOS, PROV-O, schema.org, RDF, OWL, and Dublin Core,
  with explicit node criteria and edge domain, range, direction, and symmetry.
- Semantic quarantine and review workflow for invalid generated names and relationships.
- Evidence-derived confidence with persisted 95% Wilson intervals, sample size, factors,
  method, and calculation timestamp.
- Full-page graph node details with zoom-in navigation, context validation, read-only
  confidence, editable manual notes, relationship direction, and semantic-analysis retry.
- Voice prompt controls in Home Ask and Graph Ask.
- Ontology triples synchronized into HippoRAG and retained across sidecar rebuilds.
- Sidebar drag-and-drop ordering and inline note/folder management.

### Changed

- Replaced transitive threshold clustering with deterministic medoid selection and
  silhouette-based cluster count; pending semantic nodes receive provisional colors.
- Graph labels now render once as readable words instead of initials or overlapping text.
- Every node type has a distinct geometry; note roots remain Berry red and insights use a
  highlighted rectangle while context controls the remaining palette.
- Replaced generic graph relationships with canonical ontology roles such as `mentions`,
  `references`, `supports`, `prerequisite_for`, `example_of`, and `contextualizes`.
- Node edits invalidate stale confidence and automatically queue enrichment, Judge,
  expansion, clustering, and graph statistics recalculation.
- New note always opens the editor, including when invoked outside the Brain workspace.
- Insights can be created from Flow answers and generated automatically on a configurable
  interval, defaulting to 24 hours.

### Fixed

- Judge Settings content can scroll instead of being clipped.
- Removed repeated `connections` filler from insight evidence formatting.
- Graph RAG excludes quarantined artifacts and ranks typed, directed relationships by the
  lower bound of calculated confidence.
- PWA code assets now refresh network-first, preventing stale JavaScript after a new deploy.

## 1.3.0 - 2026-08-08

### Added

- Exclusive Cloud XOR Local AI configuration with provider presets, normalized model loading,
  and explicit generation, embedding, Judge, and HippoRAG slots.
- Persistent grounded Ask Flow with ordered evidence, isolated sessions, cancellation, and
  graph inference continuation.
- Global Check Online research runs with progress, cancellation, SSRF protection, untrusted
  evidence storage, and review before promotion.
- Semantic graph profiles, stable clusters, accessible topic colors, reserved vault namespaces,
  pending-state styling, homonym separation, and explainable node analysis.
- Progressive graph nodes/edges/deltas, layout worker, canvas level-of-detail, and a browser
  stress gate for 10,000 nodes and 40,000 edges.
- Operational HippoRAG worker integration for index, delete, reconcile, and rebuild jobs.

### Changed

- Enabled SQLite WAL, a 30-second busy timeout, and per-connection foreign keys so
  authenticated reads remain available while the worker persists graph updates.
- Preloaded the critical Settings and Graph panels after workspace hydration to keep
  their first interaction within the release performance budget.
- Rebuilt graph node details around evidence, provenance, Ask, analysis, review, and actions.
- Reorganized Settings and mandatory onboarding for non-technical users while preserving
  technical health and provider controls.
- Graph scan now returns canonical rebuilt state instead of waiting for a delayed worker pass.
- Note-bound jobs follow stable note IDs across renames and reject changed content, eliminating
  false HTTP 404/provider failures.
- Backup metadata now derives note/job counts from the exported tables and is checksum verified.
- Updated FastAPI/HippoRAG runtime packages, PostCSS, NanoID, brace-expansion, and js-yaml to
  close current dependency advisories.

### Verification

- 352 API tests plus 55 subtests, 44 Worker tests, and 7 HippoRAG tests.
- 43 Playwright E2E checks including accessibility, mobile, public/authenticated route budgets,
  graph workflows, onboarding, Settings, Flow, research, and 10k graph stress.
- 5,000-node/20,000-edge API graph gate: p95 2.54 s, 11.3 MB payload, 82.1 MB peak memory.
- Semantic Recall@10/MRR/NDCG@10 of 1.0; cognitive and insight maturity gates pass.
- Ruff, ESLint, TypeScript, production build, architecture, security, dependency, container,
  backup/restore, migration, SBOM, and runtime smoke gates are release requirements.

## 1.2.0 - 2026-07-29

### Added

- Capability-based Model Router and invocation ledger for generation, embeddings, Judge, and
  retrieval workloads.
- Deterministic, single-model, and committee RAG Judge modes with calibration evidence.
- Optional HippoRAG sidecar foundation and RRF retrieval across lexical, vector, and graph data.
- Provider dropdowns with automatic endpoint presets and normalized cloud model discovery.
- User-focused graph sidebar, Ask emphasis, expanded Settings, default local/dev owner, and
  updated public landing/docs.

### Changed

- Consolidated provider health, privacy consent, provenance, and model selection in Settings.
- Hardened release images, dependency pins, SBOM/provenance workflows, and default-owner
  production blocking.

## 1.1.0 - 2026-07-22

### Added

- Persisted graph inference with server-owned evidence and an idempotent **Create insight** flow.
- Model Router domain policy, privacy-preserving invocation ledger, provider retries,
  concurrency limits, circuit breaking, cancellation accounting, and Monitor diagnostics.
- Cognitive maturity endpoint and deterministic release gates for retrieval, insight quality,
  grounding, provenance, stale cleanup, graph idempotency, and diagnostic isolation.
- Large-graph projection benchmark covering 5,000 nodes and 20,000 edges.
- Cooperative cancellation for queued/running jobs and claim-scoped exactly-once Worker inbox.
- Queue SLO for pending age, stale running work, and dead letters, surfaced in Monitor.
- Atomic staged restore with schema upgrade, integrity checks, full-vault replacement, and
  coordinated database/vault rollback.
- Automated WCAG A/AA, keyboard, reduced-motion, LCP, CLS, transfer, and INP-candidate gates.
- Operations runbook covering checkpoint upgrades, backup verification, rollback, recovery,
  and incident triage.

### Changed

- Graph insight creation now queues durable projection instead of mutating the graph twice.
- Knowledge Insights reject system diagnostics, generic claims, unsupported hypotheses, and
  raw implementation data.
- Worker terminal messages require the active claim token; stale or duplicate messages cannot
  overwrite a newer claim.
- Graph reads avoid ORM hydration and no longer mutate state, reducing large-graph latency.
- Documentation now defines BerryBrain as hybrid RAG plus a persistent Knowledge Graph and
  Semantic Data Layer, and explicitly states that BerryBrain does not fine-tune models.
- Public Docs, FAQ, architecture diagrams, version metadata, and engineering evidence were
  aligned with the current implementation.

### Verification

- 278 API tests plus 55 subtests.
- 37 Worker tests.
- 26 production-browser tests.
- 81% branch coverage with a critical-module coverage gate.
- Ruff, formatting, progressive MyPy, ESLint, TypeScript, production build, and cognitive
  release gate pass locally.

### Known maturity gates

- Real 30-day insight usefulness outcomes are still required for a 100% cognitive claim.
- Manual screen-reader evidence, historical restore fixtures, external disaster recovery, and
  further legacy-boundary isolation remain engineering gates.

## 1.0.1 - 2026-07-14

### Changed

- Consolidated the self-hosted workspace, landing page, local owner setup, provider onboarding,
  graph interactions, documentation, and release presentation after the initial v1.0 tag.
- Published the stable self-hosted release status and follow-up fixes from the v1.0 review.

## 1.0.0 - 2026-07-14

### Added

- Chunk-based hybrid retrieval, embedding provenance, semantic and insight benchmarks.
- Canonical knowledge graph writes, evidence-bearing AI edges, deduplication, undo, list accessibility mode, and node/edge actions.
- Grounded cognitive reviews with scheduling and evidence validation.
- Cognitive attachments with content MIME detection, checksums, PDF page locations, Tesseract OCR confidence, Whisper timestamp adapter, extractor selection, and derived-data cleanup.
- Versioned additive schema migrations with future-schema startup blocking.
- Checksummed SQLite/vault backups, verified restore, JSONL portability exports, and GraphML.
- Explicit cloud-content consent and a shared prompt-injection trust policy.
- Managed API/Worker token rotation, secret redaction, and security audit documentation.
- Immutable API, Worker, and Web Docker build definitions with Trivy and SBOM CI steps.

### Changed

- Worker now starts in the default Compose stack.
- Progress uses the actual pipeline stages queued for a note.
- Fresh browser settings default to local providers; cloud processing requires explicit consent.
- Knowledge Insights exclude system diagnostics and require note/graph evidence.

### Removed

- Flashcard UI and flashcard-oriented review behavior. Reviews are evidence-grounded cognitive prompts.

### Known limitations

- Audio transcription requires an installed/configured local Whisper CLI.
- Extractor subprocesses are not yet isolated in a dedicated sandbox/container.

### Release evidence

- Protected CI and 12 consecutive green container smokes.
- Immutable AMD64/ARM64 API, Worker, and Web images on GHCR.
- Keyless OIDC signatures and SPDX JSON attestations verified with Cosign.
- Final audit and downloadable SBOMs published with the GitHub release.
