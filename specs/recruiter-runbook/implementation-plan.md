# Recruiter Runbook — Implementation Plan

How to build what `design.md` specifies. The spec is the contract; this document is the
ladder. Sibling exemplar: `specs/fact-checker/implementation-plan.md`.

## Operating discipline

- **The spec is the contract.** Out-of-scope items (design.md §11) are walls, defended
  actively — including on "small" additions. Scope changes go through a spec edit first.
- **Hallucination mitigations.** Before integrating against any external surface,
  re-read the source of truth: exa-js `dist/index.d.ts` for Websets shapes, the S1
  fixture for live payloads, `specs/fact-checker/design.md` §4 for the Sonar
  request/response pattern, and the actual chassis modules (`emitter.mts`,
  `subagent.mts`, `context.mts`, `effect-runtime.mts`) before wiring to them. Cite
  file:line in PR descriptions for every chassis touchpoint.
- **House rules apply**: pnpm only, ESM `.mts`, colocated vitest, files ≤500 lines,
  no live providers in unit tests, `pnpm check-types && pnpm lint && pnpm test` green
  before any PR.
- **Git.** Implementation happens on a feature branch in the inner monorepo
  (`feat/recruiter-runbook`), merged by PR — never direct to main. Spike artifacts
  commit to the outer repo under `specs/recruiter-runbook/`.

## Deterministic-check discipline

Every behavioral claim in the spec maps to a check that executes somewhere:

| Contract                                                                         | Check                                                                     | Where it executes                    |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------ |
| Webset item envelope parses                                                      | Unit tests over the S1 raw fixture (no synthetic fixtures)                | vitest, `websets-client.test.mts`    |
| `satisfied` three-state handling (`no` → websets-rejected, `unclear` → validate) | Reducer unit tests incl. all-yes-but-one-unclear case                     | vitest, `validate.test.mts`          |
| Drop ⟺ criterion-refuted; enrichment-refuted corrects, never drops               | Reduction table tests                                                     | vitest                               |
| `independentEvidence === false` refutation downgrades to unverifiable            | Reducer test with Websets-cited-URLs-only evidence                        | vitest                               |
| Budget cap → `skipped`, and `verified` ⟹ zero skipped criterion claims           | Reduction tests at the cap boundary                                       | vitest                               |
| candidates + dropped partition; websets-rejected recorded separately             | Partition invariant test on report assembly                               | vitest                               |
| Local-store merge: re-collect appends columns, preserves verdict overlay         | Merge unit tests (same itemId, new enrichmentId)                          | vitest                               |
| Incremental validation: verdict-bearing claims not re-purchased                  | Resume-path test with pre-seeded overlay                                  | vitest                               |
| Sonar response shape                                                             | Zod parse of `response_format` output; fail-loud on mismatch              | runtime + vitest against S2 fixtures |
| NDJSON progress protocol                                                         | Round-trip test: CLI emitter output → api parser → RecruiterRunStatus     | vitest                               |
| JobSpec validation errors are field-level                                        | Parse-failure message tests (shared schema, from both CLI and api route)  | vitest                               |
| Poll timeout & `paused` → WebsetError                                            | Injected-clock tests                                                      | vitest                               |
| CSV shape                                                                        | Golden-file test from a fixture RunReport                                 | vitest                               |
| API spawn lifecycle (running → succeeded/failed, restart recovery from disk)     | Route tests with a stub child process                                     | vitest                               |
| Types & style                                                                    | `pnpm check-types`, `pnpm lint` (zero warnings)                           | CI / pre-PR                          |
| End-to-end reality                                                               | One live `glassbook recruit` (reusing the S1 webset) + one manual UI pass | pre-PR, documented in PR             |

## The ladder

Each step names its scope, what it will NOT produce, and its done-check.

**Step 1 — Spike S1: envelope fixture (outer repo).**
`scratch/probe-websets-envelope.mjs`: create a ~10-person webset (3 criteria,
3 enrichments), poll to idle (45-min cap), dump raw webset + items JSON to
`scratch/fixtures/`. NOT: any production code.
_Done:_ fixture committed; envelope diffed against exa-js 2.3.0 types; timings and
yes/no/unclear distribution noted in `scratch/findings.md`.

**Step 2 — Spike S2: Sonar calibration (outer repo).**
`scratch/probe-sonar-person-claims.mjs`: ~15 claims derived from S1's real candidates

- a few planted falsehoods; measure verdict distribution, disambiguation behavior,
  prompt-shape tournament (claim-only vs +websets-references vs +person-context).
  NOT: any production code.
  _Done:_ `scratch/findings.md` records the distribution, the winning prompt (frozen
  verbatim for `perplexity.mts`), and the drop-guard decision (whether refuted-drops
  require `high` confidence); spec updated if S2 contradicts it.

**Step 3 — Shared schemas.**
`packages/shared` gains `recruiter.mts`: `JobSpec`, `RecruiterProgressEvent`,
`RecruiterRunStatus`, `RunReport`, `CandidateReport`, `CandidateItem`, `ClaimVerdict`
(Zod + inferred types). NOT: any consumer code.
_Done:_ schema unit tests incl. field-level error messages; workspace typechecks.

**Step 4 — Chassis widenings.**
`GlassbookErrorTag` + `'WebsetError' | 'ValidationError'`; `emitter.persistJson()`
with `persistState` delegating to it. NOT: recruiter modules.
_Done:_ existing glassbook tests still green; persistJson unit test.

**Step 5 — Websets client.**
`runbooks/recruiter/websets-client.mts` over exa-js (new dep, pinned exact):
createWebset, pollUntilIdle (injected clock, `paused` → WebsetError), incremental
collectItems, raw item → `CandidateItem` parse (enrichment-description join by
enrichmentId). Patterns transliterated from the fork's `helpers.ts`/`projections.ts`.
NOT: sections, orchestrator.
_Done:_ parse tests over the S1 fixture; poll tests with injected clock.

**Step 6 — Recruiter types + intake + orchestrator skeleton.**
`types.mts` (config/state/section ids/budgets/RecruiterCell), `schemas.mts`
(WebsetSpec, CandidateClaim), `sections/intake.mts` (JobSpec → WebsetSpec via
runPlanSubagent, criteria≤5/enrichments≤10 enforced by schema), orchestrator running
intake only. NOT: webset/validate/report sections.
_Done:_ WebsetSpec schema-bound tests; orchestrator failure-path test (intake error →
fail cell + persisted partial state).

**Step 7 — Webset sections + local store.**
`sections/webset.mts` (create/adopt via config.websetId; incremental collect into the
local store; three-state split incl. websets-rejected records), local-store merge
semantics in state. NOT: validation.
_Done:_ merge + three-state unit tests; optional live smoke adopting the S1 webset.

**Step 8 — Validation.**
`perplexity.mts` (validateClaim with the S2-frozen prompt, Zod response schema,
withRetry; failure → unverifiable-with-error) and `sections/validate.mts` (claim
derivation, criteria-first ordering under maxValidations, bounded parallelism 5,
verdict reduction incl. independence downgrade and any S2 drop-guard). NOT: report.
_Done:_ the reduction rows of the check table above all pass; derivation tests over S1
fixture candidates.

**Step 9 — Report + CLI.**
`sections/report.mts` (RunReport, notebook table cell, CSV, sidecar via persistJson)
and the `recruit` subcommand (`--params/--count/--webset/--max-validations/--run-dir/
--progress ndjson/--out/--env-file`; NDJSON to stdout, logs to stderr). NOT: api/web.
_Done:_ partition + CSV golden tests; NDJSON round-trip fixture produced for Step 10;
**live e2e**: `glassbook recruit --webset <S1-id>` end-to-end, artifacts inspected.

**Step 10 — API layer.**
`packages/api/server/recruiter.mts`: POST /api/recruiter/runs (spawn CLI, processes
registry), GET status (memory + disk fallback), GET csv; mounted in http.mts. NOT: web.
_Done:_ stub-child route tests (status transitions, restart recovery, exit-code → failed
with websetId).

**Step 11 — Web UI.**
Recruiter Utility card (home.tsx/srcbook-cards.tsx), JobSpec form modal, run route
(2s polling; status → results table with expandable evidence rows, websets-rejected +
dropped sections, Download CSV, Open audit notebook via createSession). NOT: sorting/
filtering/editing (out of scope §11).
_Done:_ manual UI pass of the full loop (form → progress → table → CSV → notebook),
screenshots in the PR.

**Step 12 — Drive-bys, docs, verification.**
Delete `packages/api/apps/templates/` (orphaned app-builder remnant); replace
`workflows/prewritten_runbooks/recruiter-utility.md` with a pointer to the spec; add
Webset/glassbook terms to the workspace cSpell dictionary; update `V0-STATUS.md`/
`ROADMAP.md` if they reference runbooks.
_Done:_ `pnpm check-types && pnpm lint && pnpm test` green at the workspace root; PR
opened with the live-run evidence from Steps 9 and 11.

## Sequencing notes

- Steps 1→2 are strictly ordered (S2 consumes S1's candidates) and block Step 8's
  prompt only — Steps 3–7 can proceed in parallel with S2.
- Steps 3, 4, 5 are independent of each other after Step 1 (Step 5 needs the fixture).
- The S1 webset is deliberately kept (no cleanup) so Steps 7 and 9 can adopt it via
  `--webset` for cheap live smokes.

## PRESERVE (at the end)

Store to ruflo memory (namespace `patterns`): the S1 envelope findings, the S2 verdict
distribution + winning prompt rationale, the spawn-don't-import cycle-avoidance pattern
for api→glassbook, and any Websets API gotchas the spikes surface. Not: anything already
written in design.md or this plan.
