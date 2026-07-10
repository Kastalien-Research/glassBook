# Fact Checker — Design Spec

Working spec for the first fact-checker notebook. Captures decisions made during the design conversation; open questions are at the bottom.

Scope of this document: the **single-claim** slice of the broader workflow described in `prompts/fact-checker/workflow-diagram.md`. Claim extraction and scorecard aggregation are out of scope here and will be addressed separately.

---

## 1. Goal

Build a Srcbook notebook that takes a text input (assumed to contain a single claim), retrieves supporting/refuting evidence via search, judges the claim against that evidence, and emits a structured verdict on stdout. The notebook must be runnable as a pipeable CLI utility so that an agent (interactive or scripted) can invoke it and consume the output as the next stage of a pipeline.

> Empirical validation of the pipeline design (probes 1–5 against the Sonar API) is captured in `findings-diagnostic-20.md`. Key data points referenced throughout this spec live there.

---

## 2. Form factor

**Notebook as the artifact, pipeable CLI as the delivery surface.**

A new `srcbook run <path>` subcommand will reuse existing primitives (`exec.mts`, `decodeDir`, the spawn helpers) and walk cells sequentially, replacing the WebSocket broadcast layer with stdout/stderr forwarding. JSON on stdout; diagnostics on stderr.

### Why a notebook, not a plain script

The notebook form factor is load-bearing for this project, not decorative:

- **Same artifact, two audiences.** Prose between cells documents intent for the human reviewer _and_ is delivered as the user-voice prompt to in-cell LLM calls. No drift between docs and prompts.
- **Boundary-deterministic, content-stochastic.** Cells fire in fixed order with typed contracts; the LLM/search calls inside cells vary. Cell boundaries are agent-auditable commit points even when cell internals are nondeterministic.
- **Cell granularity is a design discipline.** Forcing one transformation per cell resists tangled code and produces a runbook a reviewer can audit cell-by-cell.

The prose is a _parameter on a structured input_, not a control-flow signal. The orchestrating agent invokes the notebook; it does not interpret the prose.

---

## 3. Pipeline

Four cells, one transformation each, in order:

1. **Ingest** — read input from the run dir, produce a typed `Claim`.
2. **Search** — call Perplexity Sonar in structured-output mode against `SonarFactCheckResponse` (see Section 4). Sonar performs both retrieval and stance/confidence classification in one call. Output: typed Sonar response + side-channel `search_results[]`.
3. **Compose Verdict** — pure-code transformation. Apply the `confidence`-driven inconclusive rule (Section 4 invariants), bucket the score, join Sonar's evidence items against `search_results[]` for `title` and `snippet`, assign per-evidence `weight`, and assemble `Provenance`. No LLM call.
4. **Emit** — serialize the final `Verdict` to stdout JSON.

This is the **thick search** variant (Q1 resolution): the single Sonar call carries the entire LLM-judgment surface. There is no OpenAI Judge cell. Empirical justification is in `findings-diagnostic-20.md` — Sonar's `confidence` enum reliably flags inconclusive cases, and stance classification was 100% accurate on the 16 unambiguous diagnostic claims.

Tradeoff accepted: Sonar's `supported` boolean is unreliable when `confidence === "insufficient_evidence"`. Compose Verdict treats that combination as inconclusive and ignores `supported` in that case — translation is mechanical, not a re-judgment.

### Cell layout on disk

A schemas-only cell precedes the numbered pipeline cells. Per Q2 (shared schemas cell) and Q4 (numeric prefix):

```
src/
  00-schemas.ts          # exports all Zod schemas + their inferred TS types
  01-ingest.ts           # imports schemas, reads ${SRCBOOK_RUN_DIR}/input.json, exports Claim
  02-search.ts           # imports Claim, calls Sonar, exports SonarFactCheckResponse + SonarSearchResult[]
  03-compose-verdict.ts  # imports Sonar outputs, applies translation table, exports Verdict
  04-emit.ts             # imports Verdict, writes JSON to stdout
```

The Ingest cell consumes `input.json` which conforms to the same shape it exports:

```ts
type Claim = {
  text: string; // the single claim to fact-check
  overrides?: SonarOverrides; // optional runtime parameters
};

type SonarOverrides = {
  searchMode?: 'web' | 'academic' | 'sec'; // maps to Sonar's search_mode field
};
```

First cut is intentionally narrow: only `searchMode`. Other override fields (recency filter, domain allowlist, context size, model selection) are deferred to iteration 2 — see Q13.

The canonical Zod source for all types in this section lives in `scratch/schemas-draft.ts` until the notebook structure is created, at which point it moves into `src/00-schemas.ts` as the shared-schemas cell.

---

## 4. Output schema

```ts
type Verdict = {
  score: -1 | 0 | 1 | 2 | 3; // verisimilitude (discrete). 0 = fully refuted, 3 = fully supported. -1 reserved for inconclusive.
  verdict: boolean | 'inconclusive'; // true = supported, false = refuted, "inconclusive" only when inconclusive === true
  inconclusive: boolean; // explicit discriminator. true ⇒ verdict === "inconclusive" and score === -1.
  evidence: Evidence[];
  provenance: Provenance;
};

type Evidence = {
  url: string;
  title: string;
  snippet: string;
  stance: 'supports' | 'refutes';
  weight?: number; // omitted in iteration 1 (no weighting scheme yet). Range TBD when introduced.
};

type Provenance = {
  sonarModel: string; // e.g. "sonar-pro" — the model that did retrieval + judgment
  sonarRequestId?: string;
  timestamp: string; // ISO-8601
  sonarUsage: SonarUsage; // full Sonar `usage` block (token counts + per-component cost)
  // additional fields as they become useful
};
```

**Invariants:**

- `inconclusive === true` ⟺ `verdict === "inconclusive"` ⟺ `score === -1`. All three move together; redundancy is intentional for ergonomic filtering by downstream consumers.
- When `inconclusive === false`, `verdict ∈ {true, false}` and `score ∈ {0, 1, 2, 3}`.

**Sonar-side typed shapes** (used by the Search cell and embedded into Provenance):

```ts
// The structured response we ask Sonar to produce via response_format.json_schema.
// This is the load-bearing contract — Compose Verdict translates this into Verdict.
type SonarFactCheckResponse = {
  supported: boolean; // best-judgment boolean. Unreliable when confidence === "insufficient_evidence".
  confidence: 'high' | 'medium' | 'low' | 'insufficient_evidence';
  summary: string; // 1-3 sentence narrative for human review
  evidence: SonarEvidenceItem[]; // per-source classification, selective subset of citations
};

type SonarEvidenceItem = {
  url: string; // matches a URL in citations[] / search_results[]
  stance: 'supports' | 'refutes';
  excerpt: string; // short paraphrase of how this source bears on the claim
};

// Side-channel results returned alongside the structured message content.
// Used by Compose Verdict to populate title and snippet on the final Evidence[].
type SonarSearchResult = {
  title: string;
  url: string;
  snippet: string; // may be empty string
  source: 'web' | 'attachment';
  date?: string; // publication date (ISO or MM/DD/YYYY observed)
  last_updated?: string; // crawl/refresh date (often present even when date is not)
};

type SonarUsage = {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  search_context_size?: string;
  citation_tokens?: number;
  num_search_queries?: number;
  reasoning_tokens?: number;
  cost: {
    input_tokens_cost: number;
    output_tokens_cost: number;
    reasoning_tokens_cost?: number;
    request_cost?: number; // web search request cost (USD)
    citation_tokens_cost?: number;
    search_queries_cost?: number;
    total_cost: number;
  };
};
```

Notes:

- The `Verdict.score` is _not_ surfaced as a confidence field — it represents verisimilitude. The 90% accuracy target is a **project-level** expectation, not an output field. Sonar's `confidence` enum lives on `SonarFactCheckResponse` and is used by Compose Verdict for the inconclusive determination; it does not appear on `Verdict` directly.
- All cell-to-cell handoffs are Zod-validated structs. The same Zod schemas drive Sonar's `response_format` constraint and the audit-sidecar validation.

**Compose Verdict translation rules** (deterministic mapping from `SonarFactCheckResponse` to `Verdict`):

| Sonar `confidence`            | Resulting `verdict` / `score`                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `insufficient_evidence`       | `verdict: "inconclusive"`, `score: -1`, `inconclusive: true`. `supported` is **ignored**.                                 |
| `low`                         | `verdict: "inconclusive"`, `score: -1`, `inconclusive: true`. `supported` is **ignored** (per Q9 resolution — see below). |
| `high` + `supported: true`    | `verdict: true`, `score: 3`                                                                                               |
| `high` + `supported: false`   | `verdict: false`, `score: 0`                                                                                              |
| `medium` + `supported: true`  | `verdict: true`, `score: 2`                                                                                               |
| `medium` + `supported: false` | `verdict: false`, `score: 1`                                                                                              |

`Evidence[]` is produced by joining each `SonarEvidenceItem.url` against `SonarSearchResult.url` to populate `title` and `snippet`, in Sonar's original order. URL match was 100% across diagnostic probes — if a mismatch is ever observed at runtime, fail loudly. `weight` is **omitted** in iteration 1 (no weighting scheme yet); the field is optional on the schema so it can be added later without a breaking change (see Q8).

---

## 5. Tool stack

| Concern              | Tool                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notebook runtime     | Srcbook (TypeScript)                                                                                                                               |
| Invocation           | New CLI subcommand `srcbook run <path>`                                                                                                            |
| Retrieval + judgment | Perplexity Sonar `sonar-pro` (structured-output mode, `web_search_options.search_context_size: "medium"`, `search_recency_filter: "year"` per Q10) |
| Schema definition    | Zod (single source of truth for the Sonar `response_format` schema, ESM-typed cell handoffs, and audit-sidecar validation)                         |
| Secrets              | Env passthrough from the invoking shell (`PERPLEXITY_API_KEY`)                                                                                     |

The only LLM call in the pipeline is the Sonar call inside the Search cell. There is no OpenAI dependency in the first-cut design. `sonar-reasoning-pro` is a documented fallback for higher-difficulty claim classes (probe 5 showed it adds 10% cost and 2-3× latency for no observable accuracy gain on this workload).

Reference shape (for structured-in/structured-out only, not to be copied):

- https://github.com/perplexityai/api-cookbook/tree/main/docs/examples/fact-checker-cli
- https://docs.perplexity.ai/docs/sonar/quickstart

---

## 6. Runtime mechanics

### Invocation flow

When `srcbook run <path>` fires:

1. Resolve the notebook to its exploded srcbook dir (`~/.srcbook/<id>/`).
2. Read invoker input from stdin and/or argv.
3. Create a per-run scratch dir at `~/.srcbook/runs/<id>/<ISO-compact-timestamp>-<8char-hex>/` (sibling layout per Q3, name format per Q14).
4. Write parsed input to `${runDir}/input.json`.
5. Set `SRCBOOK_RUN_DIR=<runDir>` when spawning each cell process.
6. Walk code cells in document order via the existing `tsx({...})` / `node({...})` spawn helpers, forwarding stdout/stderr to the parent's stdout/stderr.
7. Exit with the final cell's exit code.

### Cell-to-cell wiring (two channels, in different roles)

**ESM imports = runtime contract.** Cells import typed values from prior cells (`import { evidence } from './02-search.js'`). The TypeScript compiler enforces the contract; refactoring and IDE tooling work across cells; cells stay independently runnable for debugging.

**Audit sidecars = inspection artifact.** Each cell, after producing its output, also writes it to `${SRCBOOK_RUN_DIR}/<cell-name>.out.json` via a shared helper that Zod-validates against the same schema used for the ESM export. A reviewer can `ls` the run dir and see the entire pipeline as files; failed runs can be replayed by feeding a prior sidecar into a downstream cell.

Net effect: the schema is the single source of truth; ESM gives compile-time safety and clean source; sidecars give post-hoc visibility.

### Runtime parameter overrides

The CLI invoker can pass flags that augment Sonar's request. These land in `input.json` alongside the claim text and the Search cell maps them onto Sonar fields. Natural landings:

| CLI flag intent               | Sonar field                                    |
| ----------------------------- | ---------------------------------------------- |
| "prioritize academic sources" | `search_mode: "academic"`                      |
| "only recent sources"         | `search_recency_filter: "year"` / date filters |
| "trusted sources only"        | `search_domain_filter: ["..."]`                |
| "be thorough" / "be fast"     | `web_search_options.search_context_size`       |
| "use the reasoning model"     | `model: "sonar-reasoning-pro"`                 |

Specific CLI flag names and parsing are deferred to implementation.

---

## 7. Failure & audit

- **Default failure mode:** loud. Unexpected errors bubble up with non-zero exit codes.
- **Inconclusive case:** when Sonar returns `confidence: "insufficient_evidence"`, Compose Verdict emits `inconclusive: true`, `verdict: "inconclusive"`, `score: -1` (per Section 4 invariants). Not an error; the absence of confident judgment is a valid output distinct from a runtime failure.
- **URL mismatch:** if any `SonarEvidenceItem.url` is absent from `SonarSearchResult.url`, fail loudly. (Probe 3 showed 100% URL match; a mismatch indicates Sonar drift worth surfacing rather than silently dropping evidence.)
- **Audit:** every cell's input and output is persisted under `${SRCBOOK_RUN_DIR}/` as Zod-validated JSON. The Search cell's sidecar includes the full Sonar request and response, including the side-channel `search_results[]` and the `usage` block, so a reviewer can re-derive the Verdict from the sidecar alone.

---

## 8. Open questions

### Resolved

1. **Search vs. Extract Evidence split** — **Resolved: thick search.** Single `sonar-pro` call with extended schema produces `supported`, `confidence`, `summary`, and per-evidence stance. Compose Verdict does mechanical translation; no OpenAI Judge. Empirical basis: `findings-diagnostic-20.md` (16/16 on unambiguous claims, reliable `insufficient_evidence` flagging on subjective claims).

2. **Zod schema location** — **Resolved.** A shared `schemas.ts` cell inside the notebook. Single source of truth for the Sonar `response_format` JSON schema, ESM-typed cell handoffs, and audit-sidecar validation.

3. **Audit run-dir location** - **Resolved.** `~/.srcbook/runs/<id>/<timestamp>/` (sibling).

4. **Cell file naming convention** — **Resolved.** Numeric prefix (`01-ingest.ts`, `02-search.ts`, `03-compose-verdict.ts`, `04-emit.ts`) for visible order in `ls`.

5. ~~**OpenAI structured-output mode on judge cell.**~~ **Obsoleted by Q1.** There is no Judge cell.

6. **Run dir lifecycle** — **Resolved.** Keep runs from the last 90 days; older runs are pruned.

7. ~~**Schema for the "couldn't determine" verdict.**~~ **Resolved.** `inconclusive: boolean` discriminator with `verdict: "inconclusive"` and `score: -1`. See Section 4 invariants.

### Still open

8. **Per-evidence `weight` semantics.** **Partially resolved.** Iteration 1 omits the field entirely — `weight` is optional (`weight?: number`) on the `Evidence` schema and Compose Verdict does not emit it. Rationale: a uniform `1.0` placeholder would tempt downstream consumers to write meaningless sorts/filters. Type-honest now; required and populated when a real weighting scheme lands. Candidates for iteration 2: (a) source-domain heuristic (`1.0` for wikipedia/britannica/`.gov`, `0.7` for blogs, `0.5` for forums/social), (b) snippet-length / source-recency derived, (c) LLM-judged via a small Judge call reintroduced later.

9. **Score bucketing for `confidence === "low"`.** **Resolved: `low` is inconclusive.** Compose Verdict treats `low` identically to `insufficient_evidence` — emit `inconclusive: true`, `verdict: "inconclusive"`, `score: -1`, and ignore `supported`. Rationale: "low" in Sonar's vocabulary means "some evidence but contested or ambiguous." For a fact-checker whose purpose is honest verdicts, refusing to commit on contested evidence is safer than committing with a hedged score. We have not seen `low` in any diagnostic probe yet, so this default may be revisited after live use produces examples; if `low` turns out to be common and substantively different from `insufficient_evidence`, a distinct score bucket can be introduced.

10. **Burj-Khalifa-style temporal near-misses.** **Resolved** Always pass search_recency_filter: "year" when no recency override is provided.

11. **Default for `web_search_options.search_context_size`.** **Resolved: `medium`.** Probe-validated (~$0.017/claim, ~5s). `low` is worth experimenting with as a cost-reducer in iteration 2, once a baseline accuracy run on `medium` gives us something to compare against.

12. ~~**`SRCBOOK_RUN_DIR` placement.**~~ **Resolved by Q3.** `SRCBOOK_RUN_DIR` is set to `~/.srcbook/runs/<id>/<timestamp>/`.

13. **`SonarOverrides` field schema.** **Resolved for iteration 1: hardwired mirror.** Iteration 1 is `{ searchMode?: "web" | "academic" | "sec" }` — a 1:1 mirror of Sonar's `search_mode` field, hardwired into the Search cell with no abstraction layer. Iteration 2 will add the remaining candidate fields (`recencyFilter`, `domainAllowlist`, `contextSize`, `model`) and introduce a domain-vocabulary abstraction over Sonar's API surface; the iteration-1 mirror is acceptable because it will be reworked rather than extended.

14. **Run dir collisions and timestamp format.** **Resolved.** Run dir name is `<ISO 8601 compact>-<8-char random hex>` — e.g. `2026-05-12T173045-a1b2c3d4`. ISO 8601 because it sorts lexicographically (cleanup sweeps and `ls -lt` ergonomics). Compact form (no colons, no millis) avoids filesystem quirks and stays skim-readable. 8-char random hex handles concurrent invocations and is cheaper than PID lookup (PID isn't unique across containers anyway).

15. **`Verdict.evidence[]` ordering.** **Resolved: preserve Sonar's order.** Sonar curates and orders its evidence selection; that order presumably reflects relevance. Compose Verdict does not sort. Stance-grouped or weight-sorted output can be added later as a Compose Verdict option or downstream consumer concern if needed.

---

## 9. Out of scope (intentional, for now)

- **Claim extraction from multi-claim text** — **explicit next planned expansion** once the single-claim pipeline is built and tested. Rationale: handing an indeterminate set of claims to a single Sonar call is a poor design (no per-claim audit boundary, no per-claim verdict). Claim extraction should be its own upstream cell that produces an array of single-claim notebook invocations, each routed through the runtime described here.
- **Composite scorecard aggregation across many claims.** Depends on claim extraction.
- **Rubric for verdict derivation.** Sonar's `confidence` + the Compose Verdict translation table (Section 4) is the current rubric. A richer rubric is reasonable later but unnecessary for the first cut.
- **Per-call confidence as a Verdict field.** Sonar's `confidence` lives on the response shape and is consumed by Compose Verdict; it is intentionally not surfaced on `Verdict` directly.
- **Reintroducing an OpenAI Judge cell.** Deferred. The thick-search design relies on Sonar's `confidence` enum being a sufficient inconclusive signal. If accuracy regresses or weight assignment becomes load-bearing, a small Judge cell may reappear.
- **Rename to glassBook** — keeping `srcbook` as the package surface for scope hygiene.
