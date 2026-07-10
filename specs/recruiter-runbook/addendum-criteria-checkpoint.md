# Addendum: pilot-run findings, criteria checkpoint, and the validation channel

Date: 2026-07-05. Extends `design.md` after the first two live end-to-end runs
(the calibration run `7bpavoa9bq6jvv2buob2n8mgtk` and the post-calibration run
`vq4pe5vsr5bsgkg3s0q1lct7to`, both from the Substation Design Engineer jobspec).
The Sonar calibration itself (date anchor + sonar-reasoning-pro + think-block
parsing) landed in PR #11 and is not re-argued here.

## Findings from the live runs

**F1 — Discovery shortfall is silent.** Run 2 requested 25 candidates and
discovered 2; the pipeline reported success with no signal that the funnel came
up 92% short. Criteria gate discovery (Websets only surfaces people satisfying
all of them), so tight criteria quietly starve the run.

**F2 — Criterion semantics are compiled from the jobspec without human review.**
`requiredCredentials` goes verbatim into a drop-gating criterion. "BSEE from an
ABET-accredited university" literally excluded a candidate with a Khartoum BS
plus a University of Tennessee MSEE — a candidate the pilot recruiter would have
kept. The pipeline executed the criterion faithfully; the criterion didn't say
what the hiring manager meant. Letting the intake LLM "intent-expand"
equivalences on its own is rejected: it would be guessing hiring-manager intent
in both directions.

**F3 — The independence downgrade taxes legitimate enrichment corrections.** Two
enrichment refutations on a kept candidate were downgraded because the
correcting evidence was the candidate's own LinkedIn profile (a Websets
citation). For drop-gating criterion claims the invariant is doing its job; for
enrichment claims — whose refutation policy is "correct the cell, keep the row" —
the profile itself is the best available evidence, and the downgrade means the
cell is never corrected.

**F4 — Contact enrichments are structurally unverifiable via Perplexity.**
Email/phone values sit behind ZoomInfo/Datanyze paywalls; Sonar can see that an
address exists but not what it is. Worklist-by-design today.

**F5 — Compound criteria.** Intake emitted one criterion carrying two
independent requirements ("no senior titles" AND "not at a utility"). Compound
criteria narrow discovery, muddy per-criterion evaluation, and make a refutation
ambiguous about which half failed.

## Decisions

**D1 — Criteria-review checkpoint (addresses F1, F2, F5 at the funnel top).**
The plan/execute boundary becomes visible and human-ratifiable:

- CLI: `glassbook recruit --plan-only` runs intake only, writes the planned
  `WebsetSpec` to `<run-dir>/plan.json`, and exits 0. A new `--plan <path>` flag
  skips intake and runs the pipeline from a given (possibly hand-edited) spec,
  validated by `WebsetSpecSchema`. A bare `recruit` stays one-shot — the
  checkpoint is opt-in on the CLI, so existing agent flows are unchanged.
- API: `POST /runs` gains `planOnly`; the run enters a new
  `awaiting-approval` state carrying the plan. `POST /runs/:id/approve` accepts
  the (possibly edited) plan and spawns the execution phase into the same run
  dir. One binary still serves both surfaces.
- Web: the run page renders an approval panel when the run is
  `awaiting-approval` — editable criteria/enrichments/query, then Approve. The
  UI flow defaults to the checkpoint: no discovery credits are spent before a
  human has seen the criteria.

This is where the F2 class of problems is meant to die: the recruiter rewrites
"BSEE from ABET-accredited university" into "…or a graduate engineering degree
from an ABET-accredited university" before the webset exists.

**D2 — Discovery-shortfall warning (addresses F1).** `RunReport` carries
`requestedCount`; the CLI prints a warning and the web run page shows a banner
whenever `discovered < requestedCount`. Shortfall is never silent.

**D3 — Atomic criteria.** The intake system prompt requires each criterion to
express exactly one verifiable requirement (F5). Splitting is cheap now that a
human reviews the list (D1) — more, smaller criteria are easier to edit than
fewer, fused ones.

## Open question (deliberately not decided here)

**Q1 — Scope the independence downgrade to criterion claims only?** F3 suggests
enrichment refutations should correct cells even when the evidence is Websets'
own citation, since no drop is at stake and the profile is the natural source of
truth for profile-shaped cells. This amends the design's independence invariant
(a ratified decision), so it needs an explicit owner sign-off. Evidence so far
favors the amendment.

## Post-checkpoint decisions (2026-07-05, after run 3 — owner-ratified)

Run 3 (`6ce0kokjqfg2oe0ekj0efjal98`) ran with human-edited criteria through the
checkpoint and surfaced a 3-of-100 shortfall. Cross-run analysis of all three
form runs plus API verification established:

- **Every item Websets has ever delivered is all-yes on every criterion**
  (60/60 evaluations across three runs). Websets only materializes items that
  fully pass; all-yes-but-one-unclear candidates are visible on the dashboard
  but never become API-retrievable items. Our "unclear proceeds" policy has
  never fired; `websetsRejected` has always been 0.
- `POST /websets/{id}/searches` supports additional searches on an existing
  webset (`behaviour: "append"`, automatic dedup, sequential execution), and
  searches accept `exclude: [{source: 'webset', id}]` for cross-run dedup.
- Verdicts on profile-anchored facts are retrieval-unstable under Perplexity
  (same person's PE criterion: confirmed in run 1, unverifiable in run 3).

**D4 — Exa replaces Perplexity as the claim validator.** Owner decision,
superseding this addendum's earlier hybrid lean: the same-infra objection fails
because validation overwhelmingly corrects extraction/inference errors, and Exa
holds the profiles Perplexity cannot fetch. The independence mechanics survive
unchanged (verdict-stance evidence must cite URLs beyond the item's own Websets
references). The validation _mechanism_ (Exa Agent vs. search+contents with a
local judge) is chosen by the S3 spike below.

**D5 — Iterative discovery on one webset.** A shortfall triggers additional
`append` searches on the same webset (reformulated queries, budgeted) instead
of accepting a 3-of-100 run. One webset per jobspec accumulates across
searches; `exclude` handles cross-run dedup if a new webset is ever needed.

**Validation of the near-miss claim (owner-requested, docs + live probe).**
Confirmed against the Websets coding-agents guide and a live API probe of run 3's
webset (`wsearch_01kwtamhbbv6r9f4w9n9qq7xmg`):

- Items materialize only on passed verification (`webset.item.created` fires
  "a new item is added (passed verification)"); there is no endpoint listing
  analyzed-but-excluded candidates. Run 3 **analyzed 333 candidates and
  delivered 3** — the other 330 are API-unreachable.
- The funnel IS visible in aggregate: `search.progress.analyzed` plus
  per-criterion `criteria[].successRate`. Run 3's rates: BSEE/ABET **8.86%**
  (the empirical recall-killer), PE license 15.5%, ≥5y experience 25.8%,
  graduated ≥2018 31.4%, not-at-utility 31.7%. These numbers should be ingested
  into the RunReport — they tell the recruiter exactly which requirement to
  relax and give D6 its criteria-tuning instrument.
- **Imports are a documented side door**: `POST /imports` with URLs materializes
  arbitrary candidates as items (source `import`, enrichments run) — the
  API-shaped path for Abdalla-class recovery and recruiter-supplied candidates.
- `POST /websets/preview` runs a search without creating a webset — candidate
  checkpoint enhancement (preview results before approving spend); spike it.

**D6 — Recall at Websets, precision in the local store.** Because near-misses
are unreachable through the API, strictness moves down: the webset carries only
high-recall discovery criteria (1–2 objective ones), and the strict
requirements become local validation claims settled by D4. The local store is
the only place unclear-shaped candidates can be flipped to true/false — Exa's
container cannot be edited. Implication for the checkpoint UI: the plan review
distinguishes discovery criteria (webset) from qualification requirements
(local validation) — the plan schema grows a second list.

## S3 spike: Exa as the validation channel

Proposal under evaluation: move some or all claim validation from Perplexity
Sonar to Exa — the `/agent` endpoint (async, high-compute, schema-validated JSON
with field-level grounding) and/or People Search (1B+ profiles, `people`
category), given Exa already holds the LinkedIn profiles Perplexity frequently
cannot fetch (the dominant source of `unverifiable` in both runs).

On independence: the original objection ("the infra that produced the errors
shouldn't be charged with correcting them") is too broad. Validation
overwhelmingly catches **extraction and inference errors** (miscomputed years,
over-literal readings), which a differently-framed task over the same index
catches fine. The residual common-mode risk is **staleness**: if Exa's snapshot
is a job-change behind reality, discovery and validation agree confidently on
the same stale fact. Hence the hybrid shape rather than a swap:

- Exa validates **profile-anchored claims** (title, employer, education,
  licenses-as-listed) and fills **contact enrichments** (F4) via bounded
  contact-field schemas.
- An independent retrieval channel (Perplexity today) remains required for
  **drop-gating refutations** and recency-sensitive claims — mirroring the
  existing rule that nobody is dropped on Websets-only citations.

Spike protocol (S2 precedent): replay the settled claims from the two audited
runs through an Exa-based validator; compare settle rate, correctness against
the human-audited outcomes, cost, and latency versus the sonar-reasoning-pro
baseline. Ship only what the numbers justify.

Any validator change must ride with validator-identity resume invalidation:
resumed runs re-validate verdicts whose recorded validator (`sonar.model`
today) does not match the current one (Codex P2 on PR #11, accepted-deferred).
