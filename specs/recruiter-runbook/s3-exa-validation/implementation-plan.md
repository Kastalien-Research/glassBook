# S3 implementation plan

How to build what `design.md` specifies. Sequencing matches the handoff:
D4 validator → D5 lever → D6 split, each landing as its own PR off `main` in the
inner repo. Funnel diagnostics (the instrument) already shipped (PR #16).

## Operating discipline

- **The spec is the contract**; `design.md` §10 out-of-scope items are walls.
- Re-read the source of truth before each integration point (`validate.mts`,
  `websets-client.mts`, `recruiter.mts`, shared schemas) — cite `file:line` in
  PR descriptions.
- Exa wire shapes come from the committed probe fixtures
  (`scratch/fixtures/*-results.json`), not from memory or exa-js types (the SDK
  lags the API; probes hit raw REST and production code will too).
- TDD per repo norm; never hit live Exa/Anthropic in unit tests — fixtures from
  the probes are the test inputs.
- Every PR: full gate (`check-format && lint && check-types && test`) + a live
  `scripts/recruiter-smoke.sh engine` against the kept webset before merge.

## Deterministic-check discipline

| Contract                                                                              | Check                                                                                        | Where it executes                      |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------- |
| Exa deep response envelope (`output.content` string-JSON, `grounding`, `costDollars`) | Zod `ExaDeepResponseSchema` parse, fails loud                                                | unit tests on probe fixtures + runtime |
| Verdict mapping (confidence low/insufficient → unverifiable)                          | unit tests mirroring `perplexity.test.mts` cases                                             | vitest                                 |
| Independence stance rule survives the swap                                            | existing `finalizeVerdict` tests + new route-level tests                                     | vitest                                 |
| Validator identity stamp + resume invalidation                                        | test: sonar-stamped verdict re-enters queue under Exa validator                              | vitest                                 |
| Old `report.json` files keep parsing                                                  | schema round-trip tests on optional fields                                                   | vitest (shared)                        |
| Cost accounting (`exaCostUsd` from `costDollars.total`)                               | report totals test                                                                           | vitest                                 |
| Live engine behavior                                                                  | `recruiter-smoke.sh engine` (expect 0 call failures, refutations carry independent evidence) | manual, pre-merge                      |

## Ladder

### Step 1 — PR: Exa validator (D4)

Produces: `exa-validator.mts` (kind-routed: criterion/requirement →
deep-reasoning `POST /search`; enrichment → `POST /contents` livecrawl
preferred + local judge via the configured glassbook model), wired as
`defaultClaimValidator`; `validator: {name, model}` stamp on `ClaimVerdict`
(optional, `sonar` kept legacy); resume filter generalized (sonar-stamped
verdicts deliberately invalidate); `exaCostUsd` in totals; `EXA_API_KEY`
required at config load for recruit runs.
Will NOT produce: D5/D6 surfaces, contact enrichment, preview, any Perplexity
removal beyond the validator seam (perplexity.mts stays until a follow-up
deletes it — one logical change per PR).
Did it work: gate + fixture-driven unit tests + live engine smoke where the
run report shows exa-stamped verdicts, `exaCostUsd > 0`, and at least one
enrichment settled that the sonar baseline left unverifiable.
**Rider: Q1 sign-off ask in the PR description** (spike evidence:
`findings-exa-replay.md` §Q1). If Q1 is declined, the enrichment route's
profile-cited refutations stay downgraded — ship anyway, effectiveness noted.

### Step 2 — PR: delete the Perplexity channel

Produces: remove `perplexity.mts` + `PERPLEXITY_API_KEY` requirement; keep
`sonarCostUsd` field (0) and `sonar` verdict stamp parsing for old artifacts.
Will NOT produce: schema removals.
Did it work: gate; `replay-evaluation` of an old sonar-era run still loads.

### Step 3 — PR: D5 manual append-search lever

Produces: `createSearch` in websets-client (`behaviour: 'append'`); CLI
`--search-again <runDir|websetId>` entering the plan checkpoint pre-filled;
API `POST /runs/:id/search-again` → `awaiting-approval` reuse; web "Search
again" button next to shortfall banner + funnel panel; `mergeCollect` dedup
by itemId covered by a test.
Will NOT produce: any automatic retry; new approval state machine.
Did it work: gate + live append on the kept webset (cheap count) showing
aggregated funnel across searches on the run page.

### Step 4 — PR: D6 criteria split

Produces: optional `requirements` list on `RecruiterPlanSchema`/`WebsetSpecSchema`
(sync documented); intake prompt split (discovery 1–2 high-recall vs
qualification requirements); `requirement` claim source kind derived from the
plan, validated via the criterion route, refuted ⇒ drop; checkpoint panel two
lists; report/CSV requirement columns.
Will NOT produce: auto-demotion of low-successRate criteria (human uses the
funnel numbers at the checkpoint).
Did it work: gate + OQ4 plan-only replays of the three known jobspecs (does
intake partition sensibly without human rewrite beyond normal checkpoint
edits?) + one live run with a split plan.

### Step 5 — housekeeping rider (any PR)

Tolerance prompt fragment shared by both routes (±1y durations / ±20%
quantities — B/C missed these in the spike); enrichment definitions in the
intake prompt disambiguate "Total Experience" strings vs engineering-scoped
sums (`findings-exa-replay.md` P3).

## Deterministic checks per step

Marked TBD for independent review at implementation time, per protocol:

- Step 1: TBD (candidates enumerated in the table above)
- Step 2: TBD
- Step 3: TBD (mergeCollect dedup test is mandatory)
- Step 4: TBD (schema round-trip + intake-split fixture tests are mandatory)
