# Recruiter Runbook — Design Spec

Target-state spec for the first **pre-templated runbook** in glassBook: a preset research
pipeline that turns a job specification into a validated candidate table, delivered
through the web UI (recruiter's front door) and the CLI (agent-native surface) — both
driving the same runbook. This document describes the state of the codebase after
implementation, per the `/design-init` SPECIFY format. The canonical sibling exemplar is
`specs/fact-checker/`.

Supersedes the draft at `glassBook/workflows/prewritten_runbooks/recruiter-utility.md`.

---

## 1. Goal

Given a structured job spec (title, description, comp range, location, YOE, required
licenses/certs, ideal-candidate prose), produce a table of candidates where:

1. **Websets discovers** — an Exa Webset returns candidates matching the criteria, each
   with Websets' own per-criterion evaluations and enrichment values.
2. **Independent validators filter** — Webset cells are read as claims ("candidate X
   holds a PE license in Texas") and re-verified through an independent evidence channel
   (Perplexity Sonar). Validators may **remove, correct, or flag — never add** — the
   filter-only invariant.
3. **The surviving table is the deliverable** — with per-claim verdicts and evidence so a
   recruiter (or reviewing agent) can audit exactly why each candidate was kept, flagged,
   corrected, or dropped.

**Websets semantics carried through the whole design:** criteria are **required**
(hard requirements — a refuted criterion disqualifies), enrichments are **optional but
wanted** (data columns — a refuted enrichment corrects the cell, never drops the row).

The runbook is **preset**: the pipeline shape is fixed at authoring time. The only
LLM-planned step is translating the job spec into a Webset definition. The template _is_
the plan; there is no planning/research/work-plan phase as in the codebase pipeline.

## 2. Form factor

**A sibling runner inside `@kastalien-research/glassbook`, sharing the chassis, not the
pipeline** (option A from the design conversation), **fronted by the Srcbook web UI**.

- New module tree `packages/glassbook/src/runbooks/recruiter/` with its own orchestrator,
  section ids, config, and state types. The existing six-section codebase pipeline is
  **not modified** beyond the small additive chassis changes in Section 9.
- Reused chassis: `NotebookEmitter`, `Result<A>`/`GlassbookError`, `runResultSection`,
  `UsageMeter`, `runPlanSubagent`, `withRetry`, logger, and the budget-consumption
  contract pattern from `context.mts`.
- No git operations, no working branch, no PR. `repoDir` does not appear anywhere.
- **Two delivery surfaces, one engine:**
  - **Web UI (the product surface):** a "Recruiter Utility" entry beside the existing
    Create/Generate/Import notebook buttons on the home page. Form in → run status →
    results table + CSV download + link into the audit notebook. Section 7.
  - **CLI (`glassbook recruit`, the agent-native surface):** same runbook, scriptable.
    The API server invokes the runbook _by spawning this CLI_ (Section 7), so the two
    surfaces cannot drift.
- Artifacts: persisted notebook + JSON sidecar under `~/.srcbook/srcbooks/<id>/`,
  `report.json`, CSV.

Generalization discipline: this is the **second** pipeline shape (after codebase-update).
Shared runner abstractions get extracted when a **third** appears, not now.

## 3. Pipeline

Five sections, run in order by `runRecruiterRunbook`. The orchestrator is the only writer
of `RecruiterState`; sections return `Result<A>`.

### 3.1 `intake`

One `runPlanSubagent` call (role `planner`): `JobSpec` → `WebsetSpec` — the natural-language
Webset query, entity type `person`, up to 5 **criteria** and up to 10 **enrichments** (API
limits). Placement is policy: the planner maps hard requirements (YOE, licenses, location,
role) into criteria and wanted-but-optional data (current employer, contact surface,
notable projects) into enrichments. No separate importance flag — the criteria/enrichment
split _is_ the required/optional distinction.

Emitted to the notebook: the job spec (input) and the full `WebsetSpec` (output) as a cell.

### 3.2 `websetCreate`

Deterministic. Create the Webset via the Websets client (Section 5), record
`websetId` + an `externalId` (idempotency) in state. If `config.websetId` is provided,
skip creation and adopt the existing Webset — the resume/reuse affordance that keeps
iteration cheap (Websets runs cost real money and minutes).

### 3.3 `websetCollect`

Deterministic. Poll via the `exa-js` client until status `idle` (`paused` fails loudly as
`WebsetError`), emitting progress events (`found`/`analyzed`) as the search advances.
Observed wall-clock to idle can exceed 20 minutes, so the default overall timeout is
generous (45 min); every poll surfaces `found`/`analyzed` progress to the status view,
and **a timeout is not an error** — collect still runs afterward (the items list
endpoint works regardless), so a timed-out run leaves a usable partial store marked as
partial. (Webhooks would deliver the same populate-as-they-arrive effect
but require a publicly reachable receiver; a localhost server can't take Exa callbacks
without tunnel infra — see Out of scope.) Each raw item is Zod-parsed into `CandidateItem`, capturing identity
properties, per-criterion evaluations **including Websets' reasoning and references**
(these tell the validator what evidence Websets already relied on), and enrichment values
with their reasoning/references. Full raw payloads go to the sidecar; state holds the
parsed form. An evidence cell records counts and per-criterion `successRate`.

**The parsed items become the run's local store** — the sidecar copy is the working data
structure, not just an audit artifact. Websets is top-funnel: error-prone, shaped by
whatever the creating prompt asked for, and mutable over time (enrichments can be added
to an existing Webset later). Nothing downstream reads from Exa's hosted object after
collect; validation verdicts, cell corrections, and the report all operate on — and are
recorded in — the local store. Websets' original values are never overwritten:
corrections and verdicts are an overlay keyed by `itemId`/`claimId` (the filter-only
invariant, applied to storage). Re-collecting from the same Webset merges by `itemId`:
new enrichment columns append, existing verdict overlays survive.

Three-state criterion handling at collect (`satisfied: 'yes' | 'no' | 'unclear'`, per
exa-js `WebsetItemEvaluationSatisfied`): an item with any `'no'` evaluation is excluded
as **websets-rejected** — recorded in the local store with Websets' own reasoning, never
forwarded to validation (the runbook validates full matches; it does not rehabilitate
rejections). `'unclear'` items proceed — resolving uncertainty is what the validation
stage is for. This matters for funnel yield: requiring all-`'yes'` has been observed to
discard too much (e.g. all-yes-except-one-unclear candidates, who are often real
matches). Counts of all three are reported.

### 3.4 `validate`

The heart of the runbook. For each candidate, derive `CandidateClaim[]` — one claim per
criterion evaluation and one per non-null enrichment value (deterministic string
templating, e.g. enrichment "years of experience" = `["7"]` → "«name» has approximately
7 years of professional experience in «domain»"). Each claim gets one **thick-search
Sonar call** reusing the fact-checker pattern (`sonar-pro`, structured output,
hand-written Zod schema, `confidence` enum) with two recruiter-specific adaptations:

1. The prompt names the entity precisely (name + canonical URL + current employer if
   enriched) to fight namesake collisions, and instructs the model to report
   `insufficient_evidence` when it cannot disambiguate the person.
2. Independence is **computed, not prompted** (per S2: person-context-only beat the
   with-references shape): the validator's evidence URLs are compared against the URLs
   Websets cited for the claim, and a refutation supported only by Websets' own sources
   cannot drop or correct anything (invariant, Section 4).
3. Numeric claims templated with "approximately N" carry an explicit tolerance clause
   (±1 year for YOE-style claims) — S2 showed Sonar otherwise refutes on ~1-year
   deltas, which is technically right but wrong for recruiting purposes.

Verdict mapping (the fact-checker translation table, relabeled):

| Sonar `confidence` + `supported`                   | Claim verdict                        |
| -------------------------------------------------- | ------------------------------------ |
| `high`/`medium` + `supported: true`                | `confirmed`                          |
| `high`/`medium` + `supported: false`               | `refuted`                            |
| `low` or `insufficient_evidence` (any `supported`) | `unverifiable` — `supported` ignored |

Candidate-level reduction (the explicit filtering policy):

- **criterion claim `refuted`** → candidate **dropped** (refuting evidence kept in the
  report — "excluded because the PE license lapsed in 2023, per this source"),
- **enrichment claim `refuted`** → candidate kept; the cell is **marked refuted** with
  the contradicting evidence attached (wrong "current employer" corrects the spreadsheet,
  it doesn't disqualify the person),
- **`unverifiable`** (either kind) → kept, cell flagged `?`. Thin public web presence is
  normal for good candidates; absence of evidence never drops a row,
- all criterion claims validated and `confirmed`, no refuted enrichments → **verified**;
  otherwise (any flags, corrections, or skipped validations) → **kept-flagged**.

Validation order under budget: criterion claims for all candidates first (they gate
drops), then enrichment claims until `maxValidations` is hit; skipped claims are marked
`skipped`, never silently passed. Bounded parallelism (default 5). Every validation is
recorded as a cell (input: claim + Websets evidence; processing: Sonar params; output:
verdict + evidence + usage) — the per-claim audit boundary is the notebook form factor
earning its keep.

### 3.5 `report`

Deterministic. Assemble `RunReport`: one row per surviving candidate, columns = identity,
per-criterion status glyph (✓ confirmed / ? unverifiable / — skipped), enrichment values
with their own glyphs (✗ marks a corrected/refuted cell, evidence attached), evidence
links; dropped candidates listed separately with refuting evidence. Emit as a markdown
table cell in the notebook, persist `report.json` in the run dir, write CSV. Print a
compact stdout summary (discovered / verified / flagged / dropped, Sonar spend).

Every `?` cell carries its claim's source links, so the flagged cells double as the
recruiter's manual-validation worklist — click through and check by hand what the
machine couldn't settle.

## 4. Output schema

Canonical Zod sources: **`@srcbook/shared`** for the types that cross the web/api/CLI
boundary (`JobSpec`, `RunReport`, `RecruiterProgressEvent`, `RecruiterRunStatus`);
`packages/glassbook/src/runbooks/recruiter/schemas.mts` for pipeline-internal shapes.
(`@srcbook/shared` is a leaf package already depended on by web, api, and glassbook — no
cycle.)

```ts
// ---- @srcbook/shared (crosses the UI/API/CLI boundary) ----

type JobSpec = {
  jobTitle: string;
  jobDescription: string;
  compensationRange?: string; // free text, e.g. "$120k–$150k"
  location?: string;
  yearsOfExperience?: string; // free text: "5+", "3-7"
  requiredCredentials: string[]; // licenses, certs
  idealCandidate?: string; // prose
  additionalContext?: string; // prose
};

type RecruiterProgressEvent = {
  // NDJSON on CLI stdout; api relays to the web
  phase: 'intake' | 'websetCreate' | 'websetCollect' | 'validate' | 'report';
  message: string; // human-readable progress line
  itemsDiscovered?: number;
  claimsValidated?: number;
  claimsTotal?: number;
};

type RecruiterRunStatus = {
  runId: string;
  state: 'running' | 'succeeded' | 'failed';
  websetId?: string;
  latest?: RecruiterProgressEvent;
  notebookDir?: string; // set on success; opens in the srcbook UI
  error?: { tag: string; message: string };
};

type RunReport = {
  jobSpec: JobSpec;
  websetId: string;
  discovered: number;
  candidates: CandidateReport[]; // verified + kept-flagged
  dropped: CandidateReport[];
  websetsRejected: { itemId: string; name: string; url: string; reasoning: string }[];
  totals: {
    verified: number;
    flagged: number;
    dropped: number;
    websetsRejected: number;
    sonarCostUsd: number;
  };
};

type CandidateReport = {
  candidate: CandidateItem;
  status: 'verified' | 'kept-flagged' | 'dropped';
  verdicts: ClaimVerdict[];
  validationSkipped: boolean; // any claims skipped due to the budget cap
};

// CandidateItem and ClaimVerdict also live in @srcbook/shared: they are embedded in
// RunReport, which the web results table renders. Only shapes that never leave the
// pipeline stay in glassbook.

type CandidateItem = {
  itemId: string;
  name: string;
  url: string; // canonical profile/source URL
  properties: Record<string, unknown>; // raw Websets properties block
  criteria: {
    criterion: string; // the criterion text
    satisfied: 'yes' | 'no' | 'unclear'; // exa-js WebsetItemEvaluationSatisfied
    reasoning: string;
    references: { url: string; title: string | null; snippet: string | null }[];
  }[];
  enrichments: {
    enrichmentId: string;
    description: string; // joined from the webset's enrichment
    // list — raw items carry only the id
    format: string;
    values: string[] | null; // EnrichmentResult.result
    reasoning: string | null;
    references: { url: string; title: string | null; snippet: string | null }[];
  }[];
};

type ClaimVerdict = {
  claimId: string;
  verdict: 'confirmed' | 'refuted' | 'unverifiable' | 'skipped';
  summary: string;
  evidence: { url: string; stance: 'supports' | 'refutes'; excerpt: string }[];
  independentEvidence: boolean; // any evidence beyond websetsReferences?
  sonar?: { model: string; usage: unknown }; // absent when skipped
};

// ---- glassbook runbooks/recruiter/schemas.mts (pipeline-internal) ----

type WebsetSpec = {
  query: string;
  count: number;
  entityType: 'person';
  criteria: { description: string }[]; // ≤5, required
  enrichments: {
    description: string;
    format: 'text' | 'number' | 'date' | 'url' | 'email' | 'phone' | 'options';
    options?: string[];
  }[]; // ≤10, optional-but-wanted
};

type CandidateClaim = {
  candidateId: string;
  claimId: string;
  text: string; // the single verifiable statement
  source: { kind: 'criterion' | 'enrichment'; ref: string }; // kind drives the policy
  websetsReferences: string[]; // URLs Websets already cited
};
```

Invariants:

- `status === 'dropped'` ⟺ at least one **criterion**-sourced `verdict === 'refuted'`.
- A `refuted` verdict with `independentEvidence === false` is downgraded to
  `unverifiable` by the reducer — the filter-only pass must not drop or correct anything
  purely by re-reading Websets' own sources.
- `candidates` + `dropped` partition the set that entered validation; websets-rejected
  items (any `'no'` evaluation) are recorded separately in the local store with Websets'
  reasoning. Nothing is silently discarded.
- `verified` ⟹ zero `skipped` criterion claims (a candidate can't be verified past an
  unexamined requirement).

## 5. Tool stack

| Concern             | Tool                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Candidate discovery | Exa Websets API via the official `exa-js` SDK (typed; the same client the `websets-mcp-codemode` fork is built on); `websets-client.mts` wraps it — see Q1 |
| Claim validation    | Perplexity `sonar-pro`, structured-output mode, fact-checker thick-search pattern (`specs/fact-checker/design.md` §4–5, `findings-diagnostic-20.md`)       |
| Intake planning     | Existing `runPlanSubagent` via `@srcbook/api/headless` `getModel` (role `planner`)                                                                         |
| Schemas             | Zod, hand-written (per the fact-checker's generate-vs-handwrite finding)                                                                                   |
| UI                  | Existing `packages/web` React app + `packages/api` Express/WS server (Section 7)                                                                           |
| Secrets             | `EXA_API_KEY`, `PERPLEXITY_API_KEY` via the existing `.env` chain; surfaced in the web settings/secrets UI like other keys                                 |

**Websets access — direct API, not the `websets-mcp-codemode` fork, for the pipeline
itself** (provisional; flagged as Q1). The preset pipeline is create/poll/page — three
typed HTTP calls, not an agentic tool-discovery problem; the code-mode server targets the
opposite case and would add a running-service dependency. The seam (`websets-client.mts`)
keeps its interface if the transport later becomes MCP.

**Browser use is deliberately absent from v1** (see Out of scope).

Estimated marginal cost per run (to be firmed by spikes): Websets run (provider-priced) +
~$0.018/claim. Worst case 25 candidates × (5 criteria + 10 enrichment) claims ≈ $6.75 of
Sonar; `--max-validations` (default 200 ≈ $3.60) bounds it, criteria first.

## 6. Runtime mechanics (engine + CLI)

### Invocation

```bash
glassbook recruit \
  --params ./job.json          # JobSpec JSON (required)
  --count 25                   # target Webset size (default 25)
  --webset <id>                # adopt an existing Webset; skips intake+create
  --max-validations 200        # Sonar call ceiling
  --run-dir <path>             # where report.json / candidates.csv / status land
  --progress ndjson            # structured RecruiterProgressEvent lines on stdout
  --out ./run.src.md           # optional exported notebook
  --env-file <path>            # existing env loading chain
```

`recruit` is a new Commander subcommand in `bin/cli.mts` beside `run`/`replay`. It
Zod-parses the params file (fail fast, field-level messages), builds
`RecruiterRunConfig`, and calls `runRecruiterRunbook`. With `--progress ndjson`, human
logging moves to stderr and stdout carries one `RecruiterProgressEvent` JSON per line —
this is the transport the API server consumes. Exit 0 iff the run completed and produced
a report (an empty candidate table is a valid, successful result).

### State & sections

`RecruiterSectionId = 'intake' | 'websetCreate' | 'websetCollect' | 'validate' | 'report'`,
with its own `RecruiterBudgets` record (same `{limit, used}` shape and consumption
contract as `context.mts`, keyed on the new union). `RecruiterState` follows the
LangGraph-style reduction: sections return values, `runRecruiterRunbook` assigns them.
Sections run through `runResultSection` so the Effect failure boundary stays single.

Notebook + sidecar: `NotebookEmitter.create()` as today; recruiter state persists via a
new generic `emitter.persistJson(filename, value)` to `recruiter-run.json`, leaving
`persistState`/`glassbook.json` untouched for the codebase pipeline.

### Resume

`--webset <id>` re-runs against an existing Webset: discovery is skipped, collect
re-pages the items and merges them into the local store by `itemId` (new enrichment
columns append; existing verdict overlays survive), and validate runs **incrementally**
— claims that already carry a verdict are not re-purchased from Sonar; only new or
previously-`skipped` claims consume budget. "Add two enrichments to yesterday's Webset
and refresh the table" is therefore a cheap operation, and the same path is the recovery
story after a crash or restart.

## 7. UI & server integration

**Constraint (verified):** `packages/api` cannot import `@kastalien-research/glassbook`
— glassbook depends on `@srcbook/api`, so that import is a workspace cycle. Instead the
API server **spawns the glassbook CLI as a child process**, following the existing cell-
execution precedent (`packages/api/exec.mts` spawn helpers, `packages/api/processes.mts`
registry). One binary, two doors; UI and CLI cannot drift.

### Web (packages/web)

- `home.tsx`: a `RecruiterUtilityButton` card beside Create/Generate/Import in the
  "New Notebook" section.
- `recruiter-utility-modal.tsx`: the form — the draft doc's fields, backed by the shared
  `JobSpec` schema (job title, description, comp range, location, YOE, required
  credentials, ideal-candidate prose, optional further context) plus target count.
  Submits `POST /api/recruiter/runs`, then navigates to the run route.
- New route `/recruiter/runs/:runId`:
  - **while running** — phase indicator + latest progress line (items discovered,
    claims validated M/N), polling `GET /api/recruiter/runs/:runId` every ~2s. Polling,
    not websocket: minutes-long coarse-grained progress doesn't justify new WS channels
    (Q5 records the escalation path).
  - **on success** — the results table rendered from `RunReport`: identity, criterion
    glyphs, enrichment values with glyphs, expandable row detail showing per-claim
    verdicts + evidence links; dropped candidates in a separate collapsed section with
    their refuting evidence. Buttons: **Download CSV**, **Open audit notebook** (reuses
    the existing `createSession({path: notebookDir})` → `/srcbooks/:id` flow — the audit
    notebook opens in the notebook UI Srcbook already has).
  - **on failure** — the `GlassbookError` tag/message, plus the `websetId` if one was
    created so the run is resumable.

### API (packages/api)

- `POST /api/recruiter/runs` — Zod-validate `JobSpec` (+ count), write it to a temp
  params file, spawn `glassbook recruit --params … --progress ndjson --run-dir
~/.srcbook/recruiter-runs/<runId>/`, register the child in the `processes` registry,
  parse stdout NDJSON into an in-memory `RecruiterRunStatus`. Returns `{ runId }`.
- `GET /api/recruiter/runs/:runId` — current `RecruiterRunStatus`; once the child exits 0,
  includes the parsed `report.json`. Falls back to reading `<runDir>/status.json` +
  `report.json` from disk so a server restart doesn't orphan a finished run's results
  (an in-flight run killed by restart reports failed-with-websetId; resume is manual, Q7).
- `GET /api/recruiter/runs/:runId/csv` — streams the CSV as a download.
- CSV generation lives in the runbook's `report` section (CLI writes it into the run
  dir); the API only serves the file.

Dev/build story is unchanged: `pnpm dev` (vite + api dev server), production `srcbook`
package serving the built web app — the spawn target resolves the workspace-local
glassbook binary in dev and the installed one in production.

## 8. Failure & audit

- Two new tags on `GlassbookErrorTag`: `'WebsetError'` (create/poll/page failures,
  timeout before idle) and `'ValidationError'` (Sonar/schema failures after retries).
  Everything else reuses existing tags.
- Loud by default: any section-level error fails the run, writes the failure cell,
  persists partial state, and surfaces tag + message (and `websetId`, if any) through
  `RecruiterRunStatus` to the UI.
- Per-claim Sonar failures are retried (`withRetry`); a claim that still fails becomes
  `unverifiable` with the error recorded on the verdict, and the run continues — one
  flaky validation must not destroy a 30-minute Webset run. Visible in the report, not
  swallowed.
- Audit: every intake/collect/validate/report step is a typed cell (`RecruiterCell`,
  mirroring `GlassbookCell` over the new section union); raw Webset items and full Sonar
  requests/responses live in the sidecar so a reviewer can re-derive every verdict
  without re-running anything. The audit notebook is browsable in the web UI.

## 9. Target codebase state

New files:

```
packages/glassbook/src/runbooks/recruiter/
  types.mts            RecruiterRunConfig, RecruiterState, RecruiterSectionId,
                       RecruiterBudgets, RecruiterCell
  schemas.mts          WebsetSpec, CandidateClaim (Zod; report-facing shapes come
                       from @srcbook/shared)
  orchestrator.mts     runRecruiterRunbook — sole state writer, section sequence,
                       progress-event emission
  websets-client.mts   thin wrapper over exa-js: createWebset, pollUntilIdle (2s
                       cadence; `paused` → WebsetError), collectItems, Zod parse of
                       raw items → CandidateItem (joining enrichment descriptions by
                       enrichmentId). Poll/collect/projection patterns transliterated
                       from websets-mcp-codemode helpers.ts + lib/projections.ts
  perplexity.mts       validateClaim(claim) → ClaimVerdict (thick-search Sonar call)
  sections/intake.mts
  sections/webset.mts        websetCreate + websetCollect
  sections/validate.mts      claim derivation, ordered budget, reduction
  sections/report.mts        RunReport assembly + CSV writer
  *.test.mts           colocated vitest per module

packages/web/src/components/recruiter-utility-modal.tsx
packages/web/src/routes/recruiter-run.tsx          status + results table
packages/api/server/recruiter.mts                  routes + spawn/registry/status logic

specs/recruiter-runbook/                            this spec + scratch/ spikes + fixtures
```

Changed files (small, additive):

- `packages/shared/` — new `recruiter.mts` schema module: `JobSpec`,
  `RecruiterProgressEvent`, `RecruiterRunStatus`, `RunReport`, `CandidateReport`,
  `CandidateItem`, `ClaimVerdict`.
- `packages/glassbook/src/types.mts` — `GlassbookErrorTag` gains
  `'WebsetError' | 'ValidationError'`.
- `packages/glassbook/src/emitter.mts` — new `persistJson(filename, value)`;
  `persistState` becomes a one-line caller of it.
- `packages/glassbook/src/effect-runtime.mts` — `runResultSection`/`resultSectionEffect`
  accept any section name (`string`) instead of the closed six-section union; the name
  is only used in error messages.
- `packages/glassbook/bin/cli.mts` — new `recruit` subcommand.
- `packages/api/server/http.mts` — mounts the recruiter routes.
- `packages/web/src/routes/home.tsx` + `srcbook-cards.tsx` — the Recruiter Utility card;
  router registration for `/recruiter/runs/:runId`.
- `glassBook/workflows/prewritten_runbooks/recruiter-utility.md` — replaced by a pointer
  to this spec (replace, don't deprecate).
- `packages/api/apps/templates/` — deleted (drive-by): orphaned remnant of the stripped
  Srcbook app builder; nothing references it (the `apps` tables were dropped in
  migration 0017).

Explicitly unchanged: `src/orchestrator.mts`, `src/sections/*`, the EpiOps kernel and
protocols, `@srcbook/api`'s existing routes and its `exports` contract.

Testing (behavior, not implementation; no live providers in unit tests):

- claim derivation from `CandidateItem` fixtures (spike S1 output becomes the fixture),
- verdict mapping + candidate reduction: criterion-refuted → drop, enrichment-refuted →
  correct-and-keep, `independentEvidence` downgrade, budget exhaustion → `skipped` +
  never-verified-past-skipped invariant,
- Websets client parsing against captured raw-item fixtures; poll timeout with injected
  clock,
- `JobSpec` parsing failure messages (shared schema, exercised from both api route and CLI),
- report assembly: partition invariant, CSV shape,
- api route: spawn wiring with a stub child process (NDJSON parsing → status transitions),
- plus one live end-to-end `glassbook recruit` against a tiny real Webset, and one manual
  UI pass (form → run → results → open notebook) before PR.

## 10. Open questions

### Provisionally resolved — confirm at review

1. **Direct Websets API vs `websets-mcp-codemode` fork.** **Resolved: direct typed
   client.** The fork's advantages are interactive-session affordances (Claude Code
   agents discovering an operation surface); a preset server-side pipeline shouldn't
   depend on a local Dockerized MCP service. The fork remains the surface for
   agentic/exploratory use, and `websets-client.mts` is reviewed against the fork's
   client code for transliterable pieces (envelope types, polling, error handling).
2. **Unverifiable policy.** Resolved: keep-and-flag, never drop (Section 3.4).
3. **Required vs optional claims.** Resolved by Websets' own semantics: criteria are
   required (refuted → drop), enrichments are optional-but-wanted (refuted → correct the
   cell, keep the row). No planner-assigned importance flag.
4. **Refutation evidence independence.** Resolved: any drop or cell-correction requires
   evidence beyond Websets' own citations (Section 4 invariant).
5. **Progress transport.** Resolved: CLI NDJSON on stdout → api in-memory status → web
   HTTP polling (~2s). Escalation path if finer-grained streaming is ever wanted: the
   existing `session:<id>` websocket broadcast pattern (`ws.mts` cell-output precedent).

### Open — resolve via spike before/at implementation start

**Q6 — S1: Websets item envelope — largely resolved statically.** Item _content_ is
user-contingent (criterion text, enrichment values follow from the creating prompt) and
stays opaque strings. The **envelope** turned out to be pinned by the exa-js SDK types
and corroborated by the fork's `lib/projections.ts`: evaluations are
`{ criterion, satisfied: 'yes'|'no'|'unclear', reasoning, references[{url,title,snippet}] }`
(three-valued, **not** boolean — the raw enum is `WebsetItemEvaluationSatisfied`);
enrichment results are `{ enrichmentId, format, result: string[] | null, reasoning,
references }` with descriptions joined from the webset's enrichment list (raw items
carry only the id); returned items **can** carry `'no'` evaluations (the fork counts and
filters them). Operator observations answered two more questions in advance: the
canonical item `url` is virtually always LinkedIn (good for evidence links and the
future browser tier), and wall-clock to idle can exceed 20 minutes (hence the 45-min
default timeout and incremental collect). Remaining spike, reduced to a smoke test: one
live ~10-person run to capture a raw fixture for the parsing unit tests and to verify
the live payload matches exa-js 2.3.0's types. Script + fixture land in
`specs/recruiter-runbook/scratch/`.
**Q7 — S2: Sonar calibration on person-claims — resolved (2026-07-05).** Ran 18 claims
(15 real from S1 candidates + 3 planted falsehoods) × 3 prompt shapes; see
`scratch/findings.md`. Person-context anchoring (canonical LinkedIn URL + role/employer/
location) won decisively: **~87% of real claims settled** (9 confirmed, 4 refuted, 2
unverifiable), zero planted falsehoods falsely confirmed under any shape, and one
genuine Websets error caught (criterion `yes` contradicted by Websets' own enrichment).
Consequences: the shape-C prompt + a numeric-tolerance clause is frozen for
`perplexity.mts`; no extra confidence gate on drops (medium-confidence refutations were
correct; the independence downgrade is the sufficient guard — it fired correctly once
in the sample); pilot coverage expectation ≈ 60% confirmed / 25% refuted-or-corrected /
15% worklist (n=15, recalibrate after real runs).
**Q8 — Server-restart recovery for in-flight runs.** V1: finished runs recover from
disk; an in-flight run orphaned by restart reports failed with its `websetId` for manual
resume. Automatic re-adoption deferred to iteration 2.
**Q9 — Finer-grained replay.** Largely covered by the local store: incremental
validation on `--webset` resume re-derives the report from saved verdicts and only pays
for new claims. Remaining gap (recomputing a report from the sidecar alone, zero
network) deferred to iteration 2.

## 11. Out of scope (intentional walls)

- **Browser/computer use, including LinkedIn validation — deferred pending pilot
  feedback.** v1 is deliberately two-stage: Websets (top-funnel) + Perplexity
  (verification); the flagged cells hand the remainder to the recruiter as a linked
  worklist, which is already a step-change over freehand sourcing. The LinkedIn browser
  agent is designed-for but not built: it would navigate directly to each candidate's
  canonical URL through the user's own logged-in session, read the primary source, and
  settle a whole row's claims in one visit — slotting in behind the same `ClaimVerdict`
  contract at the unverifiable→escalate seam in `validate`. Operational viability
  (LinkedIn ToS exposure lands on the user's account; is at-human-pace automated
  validation of already-sourced profiles acceptable in practice?) is a question for the
  pilot recruiter at O&J Partners. Design note for when it lands: direct observation of
  the primary source counts as _independent_ evidence even when Websets cited the same
  URL — independence means independent observation, not a different URL.
- **Rich spreadsheet interactions** in the results table (sorting, filtering, inline
  editing, column management). V1 ships the table with expandable evidence rows + CSV
  download; the CSV is the contract that counts. (A further-out nice-to-have on record:
  resurrecting the stripped Srcbook app builder as a UI _generator_ over `report.json` /
  the local store — noted, not planned.)
- **Generalizing the six-section pipeline / extracting a shared runner abstraction.**
  Happens at the third pipeline, not the second.
- **Websets monitors / recurring sourcing runs**, imports, or webhook-driven operation.
  Webhooks specifically: Exa callbacks need a publicly reachable receiver URL, which a
  local-first server doesn't have; incremental collect-while-polling (§3.3) provides the
  populate-as-items-arrive behavior without tunnel infrastructure. If the product ever
  deploys server-side, the fork's webhook receiver is the pattern to lift.
- **Outreach**: contact-drafting, CRM export beyond CSV.
- **Multi-source discovery** (LinkedIn scraping, ATS integrations): Websets is the sole
  discovery channel in v1.
- **Auth/multi-tenancy** for the recruiter routes: same trust model as the rest of the
  local Srcbook server.
