# S3: Exa validation channel + funnel levers (D4–D6)

Status: SPIKE COMPLETE — OQ1/OQ3 resolved by `findings-exa-replay.md`; Q1
ratified by owner 2026-07-06; implementation plan is the sibling `implementation-plan.md`.
Charter: `../addendum-criteria-checkpoint.md` (findings F1–F5, decisions D1–D6).
THINK: thoughtbox session `dcdcbcad-2fb0-415a-b613-ab3b450e3146` (2026-07-06).
Prereq shipped: funnel diagnostics (PR #16) — the tuning instrument D5/D6 read from.

Ratified inputs (do NOT re-litigate here):

- **D4** — Exa **replaces** Perplexity as the claim validator. Full swap; the owner
  overrode the addendum's earlier hybrid lean. What remains open is the _mechanism_.
- **D5** — Append-search on the same webset is a **manual lever** (button / CLI flag
  on shortfall runs), never an automatic retry loop.
- **D6** — Recall at Websets, precision in the local store: 1–2 high-recall discovery
  criteria on the webset; strict requirements become local validation claims.
- Independence invariant survives the swap: drop-gating refutations require evidence
  URLs beyond the item's own `websetsReferences`.
- Validator changes ride with fingerprint invalidation (today: `verdict.sonar.model`
  gate in the resume filter of `validate.mts`).

## 1. Goal

Replace the Perplexity Sonar validation channel with an Exa-based one that settles
more of the claims Sonar returns `unverifiable` (48% of the 168 audited verdicts),
without weakening drop-gating independence; give shortfall runs a human-ratified
"search again" lever; and split plan criteria into discovery (webset) vs
qualification (local validation) so strictness stops starving discovery.

## 2. Form factor

No new binaries or surfaces. Changes land inside the existing recruiter runbook:

- `ExaClaimValidator` behind the existing `ClaimValidator` seam
  (`packages/glassbook/src/runbooks/recruiter/orchestrator.mts`
  `defaultClaimValidator`; `validate.mts` is already validator-agnostic).
- D5 lever: CLI flag + API route + web button on the run page (next to the
  shortfall banner + funnel panel).
- D6 split: intake prompt + shared `RecruiterPlanSchema` second list + checkpoint
  panel rendering two lists.

## 3. Candidate mechanisms (OQ1 — decided by spike)

**Docs verification (2026-07-06) revised the addendum's assumptions** — two
instances of docs-lag caught before any code:

- The Research API (`/research/v1`) — what exa-js 2.3.0's `ResearchClient`
  targets — is **legacy and deprecated**.
- `/agent` (`POST /agent/runs`) exists and matches the addendum's description
  (async, effort-priced $0.012–$1.00/run, `outputSchema`, grounding, contact
  enrichment email $0.02 / phone $0.07), but PAYG concurrency is capped at ~2
  active runs — a 60-claim validation would serialize. It is shaped for
  list-building/enrichment batches, not per-claim validation. Demoted to bench
  candidate (revisit for F4 contact enrichment in iteration 2).
- The current per-claim sweet spot is **Deep Search**: synchronous
  `POST /search` with `type: "deep" | "deep-reasoning"`, `outputSchema` (shape)
  - `systemPrompt` (behavior), returning schema-validated `output.content` plus
    automatic field-level `output.grounding` (citations + confidence
    low/medium/high). $12–15/1k requests = **$0.012–0.015/claim** — parity with
    the sonar-reasoning-pro baseline (~$0.012/claim). Docs: do NOT put
    citation/confidence fields in `outputSchema`; grounding is automatic.

|               | A: Deep Search (`type: deep`/`deep-reasoning`)             | B: search+contents + local judge                                          | C: contents-only floor                            |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------- |
| Shape         | one sync call; schema-validated JSON + automatic grounding | exa search (incl. `people` category) → getContents → glassbook LLM judges | getContents on the item's own profile URL → judge |
| Evidence URLs | grounded citations per field                               | whatever search returned                                                  | the profile itself, by construction               |
| Independence  | plausible                                                  | natural                                                                   | never (except post-Q1 enrichment corrections)     |
| Cost/claim    | $0.012 (deep) / $0.015 (deep-reasoning)                    | ~$0.007 search + ~$0.001/page + judge tokens                              | ~$0.001/page + judge tokens                       |
| Parse risk    | server-side schema validation                              | Vercel AI SDK `Output.object` (battle-tested here)                        | same as B                                         |

C is measured as a floor, not a candidate winner: it quantifies how much of the
unverifiable mass is "the profile itself was enough" — which is also the Q1
evidence the owner asked for.

Probes hit **raw REST** (`https://api.exa.ai/search`), not exa-js — the
installed SDK (2.3.0) predates the deep search types entirely.

## 4. Spike protocol (S2 precedent, extended)

Replay settled claims from the three audited runs
(`~/.srcbook/recruiter-runs/{7bpavoa9…,vq4pe5vs…,6ce0kokj…}/report.json`,
168 verdicts total) through each mechanism; diff against the Sonar verdicts and
the human-audited outcomes.

**Stratified sample** (~40 claims), not the full set:

- ALL 7 refuted verdicts (drop-gating: highest stakes),
- ~20 unverifiable (the class Exa is supposed to rescue: PE license, education,
  employer, contact enrichments),
- ~15 confirmed (agreement check).

**Metrics per mechanism:**

1. Settle rate on the unverifiable stratum (headline).
2. Correctness vs human-audited outcomes on settled claims. Sonar verdicts are a
   _baseline_, not gold labels (retrieval-unstable: same person's PE criterion
   confirmed in run 1, unverifiable in run 3) — disagreements get case-by-case
   adjudication in the findings doc.
3. Evidence-URL diversity: fraction of verdicts whose evidence goes beyond the
   item's own `websetsReferences` — tabulated under BOTH current independence
   rules and Q1 rules (downgrade scoped to criterion claims only), so Q1 gets
   signed off with numbers.
4. Cost per claim (vs `sonarCostUsd` baselines in the run reports).
5. Latency per claim.
6. Structural reliability: schema-valid output rate, no think-block-style hacks.

**Budget:** explicit spend ceiling **$15** for the whole spike. `/agent` is priced
on a ~5-claim subset FIRST; if a full-stratum pass would exceed the ceiling, run
`/agent` on the refuted + a slice of unverifiables only.

**Probes:** `scratch/probe-exa-*.mjs` (this directory), ~50–150 lines each, no
production dependencies, fixtures committed alongside. Pre-step: verify `/agent`,
`search` (`category: 'people'`), `getContents` (`livecrawl`) request/response
shapes against current Exa docs — SDK types and my memory are not ground truth.

## 5. Integration contract (what the winner plugs into)

- **Seam:** implement the `ClaimValidator` signature used by
  `defaultClaimValidator`; return `ClaimVerdict`s. `independentEvidence` stays
  computed where it is today (mechanism-agnostic URL comparison).
- **Validator identity stamp (OQ2):** `ClaimVerdictSchema` gains an optional
  `validator: { name, model }`; `sonar` stays as the legacy stamp so old
  `report.json` files keep parsing (same optional-addition rule as the funnel
  field). The resume filter's check becomes "recorded validator identity ===
  current" — which deliberately invalidates all sonar-stamped verdicts on the
  first post-D4 resume. That is the desired re-validation, not a bug.
- **Cost accounting (OQ6):** `totals.sonarCostUsd` remains (0 post-swap);
  optional `exaCostUsd` is added. No premature per-channel generalization.

## 6. D5 — manual append-search lever

Mechanics (verified in the addendum): `POST /websets/{id}/searches` with
`behaviour: 'append'`, auto-dedup, sequential execution.

Flow composes with D1 instead of inventing a second approval surface: the
"Search again" button (web) / `--search-again` (CLI) reopens the **same
plan-review panel**, pre-filled with the previous plan and the funnel numbers
(which criterion killed recall), human edits query/criteria, approves, and the
run appends a search to the SAME webset, re-collects, and merges into the store
(`mergeCollect` dedups by itemId — verify in tests). Funnel aggregation across
searches already ships (PR #16).

OQ5 covers whether the existing `awaiting-approval` state is reused (lean: yes).

## 7. D6 — criteria split

- `RecruiterPlanSchema` (and its documented twin `WebsetSpecSchema`) gain an
  optional `requirements: [{ description }]` second list. Optional = pre-D6
  plans and one-shot runs keep parsing.
- Intake prompt emits the split: discovery criteria (1–2, objective,
  high-recall) vs qualification requirements (strict, validated locally).
- Claim derivation grows a `requirement` source kind: claims derived from the
  plan (not from Websets evaluations), evaluated per-candidate by the D4
  validator. Refuted requirement ⇒ drop (like criteria); unverifiable ⇒
  kept-flagged.
- Checkpoint panel renders two lists with distinct affordances ("gates
  discovery" vs "validated locally; refutation drops").
- Report/CSV: requirement verdicts get columns like criterion verdicts.
- Funnel diagnostics are the demotion instrument: a criterion with a
  single-digit successRate is the candidate to move into requirements.

## 8. Failure & audit

- Validation failures stay inside the `Result`/`GlassbookError` channel; no
  exceptions cross section boundaries.
- Every verdict carries validator identity + evidence; the notebook records
  per-claim cells exactly as today.
- Spike findings land in `findings-exa-replay.md` (this directory) with raw
  fixtures; decisions cite them.

## 9. Open questions

| #   | Question                                                                                     | State                                                                                                                                                                                                                                                                                                       |
| --- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OQ1 | D4 mechanism                                                                                 | **Resolved (spike)**: kind-routed Exa validator — criterion/requirement claims → deep-reasoning (independent evidence 76%, drop-safe hedging, right on the utility class); enrichment claims → contents+judge (profile is source of truth, 90% settle at ~1/75th cost); B dropped. `findings-exa-replay.md` |
| OQ2 | Validator stamp: parallel optional `validator: {name, model}` vs reusing `sonar`             | **Resolved (lean)**: parallel field; reusing `sonar` for Exa lies in the schema                                                                                                                                                                                                                             |
| OQ3 | Does `livecrawl` neutralize the staleness common-mode (discovery + validation on one index)? | **Resolved (spike)**: zero stale artifacts across 42 claims incl. current-employment ones; `livecrawl: "preferred"` on the enrichment route suffices; no second channel                                                                                                                                     |
| OQ4 | Can intake reliably partition discovery vs qualification on the three known jobspecs?        | **Open — cheap plan-only replays**                                                                                                                                                                                                                                                                          |
| OQ5 | D5 approval: reuse `awaiting-approval` state machine?                                        | **Resolved (lean)**: reuse; same panel pre-filled with funnel numbers                                                                                                                                                                                                                                       |
| OQ6 | Cost fields: generic vs per-channel                                                          | **Resolved**: keep `sonarCostUsd`, add optional `exaCostUsd`; generalize only at a third channel                                                                                                                                                                                                            |
| Q1  | Scope independence downgrade to criterion claims only                                        | **Ratified (owner, 2026-07-06)** — implemented in D4 PR #17: `finalizeVerdict` takes the claim source kind; enrichment claims exempt from the downgrade                                                                                                                                                     |

## 10. Out of scope (walls)

- `POST /websets/preview` checkpoint enhancement — noted, not built in S3.
- `POST /imports` recovery side door — manual/operator path for now.
- Contact-enrichment filling via Exa (F4) — only if the winning mechanism gives
  it for free; otherwise iteration 2.
- Browser-scraping near-misses — REJECTED by the owner as a pipeline stage.
- Any automatic retry/append loop (D5 is manual by decision).
- Upstream Srcbook web app changes beyond the run-page lever/panel.
