# Findings: Exa replay spike (S3, OQ1/OQ3)

Date: 2026-07-06. Probes: `scratch/probe-exa-{deep,search-judge,contents}.mjs`
over `scratch/fixtures/replay-set.json` (42 claims stratified from the 168
settled verdicts of runs `7bpavoa9…`, `vq4pe5vs…`, `6ce0kokj…`: all 7 refuted,
20 unverifiable, 15 confirmed). Raw results in `scratch/fixtures/*-results.json`.
Total spike spend: **~$1.02** (deep-reasoning $0.63, search $0.31, contents $0.01,
plus ~50 Sonnet judge calls) against the $15 ceiling.

## Headline table (sonar as baseline, NOT gold)

| mechanism                          | settle rate (unv) | agree (confirmed) | agree (refuted) | independent evidence | median latency | cost/claim     | schema valid |
| ---------------------------------- | ----------------- | ----------------- | --------------- | -------------------- | -------------- | -------------- | ------------ |
| A: deep-reasoning                  | **75%** (15/20)   | 93%               | 14% (1/7)       | **76%**              | 6.7s           | $0.015         | 100%         |
| B: search+judge (Sonnet)           | 90% (18/20)       | 67%               | 71% (5/7)       | 64%                  | 6.7s           | $0.007+judge   | 100%         |
| C: contents floor (profile+Sonnet) | 90% (18/20)       | 80%               | 43% (3/7)       | none by construction | **2.7s**       | ~$0.0002+judge | 100%         |

Raw agreement is misleading — adjudicating the 21 claims where mechanisms
disagreed (against profile text quoted by multiple mechanisms and the known F2/F3
case history) rewrites the story:

## Adjudicated patterns

**P1 — Sonar's refuted stratum was mostly Sonar being wrong.** 5 of the 7
sonar refutations adjudicate as errors — refuted-for-absence ("sources do not
show 15 years") on facts the profile plainly states ("Total Experience: 15
years and 1 month"), or pedantry (refusing "Electrical Engineer, P.E." because
the experience entry says "Electrical Engineer" while the headline says the
claimed string verbatim). A and C flipped these to confirmed with the profile
text quoted. **The D4 premise extends to refutations: Perplexity's retrieval
failures produced not just unverifiables but false refutations** — these were
the F3-class enrichment corrections taxed by the downgrade.

**P2 — the "not at an electric utility" criterion class splits the mechanisms.**
Everyone in the sample works at consultancies (PSE, US Power Partners, QTIB,
Kiewit, CEG, NEI, B&V). Correct answer everywhere: confirmed. A: right on all.
B: systematically wrong (conflates "serves utilities" / LinkedIn's "Utilities"
industry tag with being a utility) — my one-shot judge prompt, fixable but
unproven. C: mixed (fell for the industry tag twice). Sonar itself made the
same conflation once (Jake Yatso).

**P3 — profile-anchored enrichments are C's home turf.** Titles, degrees, and
experience strings sit verbatim in the profile text; C read them directly and
correctly ($0.0002, 2.7s), including catching a headline-vs-dated-experience
mismatch (Nick Marshall "Substation Team Lead" headline vs "Substation Engineer
III (Nov 2025–present)"). The residual hard cases are semantic: does
"professional engineering experience" mean the profile's "Total Experience"
string (13y2m, includes non-engineering roles) or the sum of engineering roles
(7y2m)? A computed the engineering-scoped sum; B/C used the raw string. That
ambiguity belongs in the enrichment/requirement definition (D6 intake prompt),
not the validator.

**P4 — A rescues what only multi-source search can reach, but hedges
refutations.** Education claims absent from the fetched profile text (Joshua
Bryant's Stony Brook BSEE) were settled only by A. But on the one true
refutation in the refuted stratum (Abdalla BSEE-from-ABET — the F2 case), A
wrote "the claim is false" in its summary yet returned confidence
insufficient → unverifiable. A's failure mode is the SAFE direction
(kept-flagged, not wrongly dropped), but it means A alone under-drops.
B refuted it correctly with independent evidence.

## OQ3 (staleness / livecrawl)

`livecrawl: "preferred"` on `/contents` returned fresh profile text (current
positions dated Nov 2025 – Jul 2026 present and correct). No stale-index
artifact surfaced anywhere in the 42-claim replay — including claims about
current employment, the recency-sensitive class. No second-channel carve-out is
justified by this data.

## Q1 evidence (owner sign-off pending)

Every P1 false-refutation correction cites the candidate's own profile — the
natural and, empirically, the _only reliable_ source for profile-shaped cells.
Under current rules those corrections all downgrade to unverifiable and the
cells never correct (F3 exactly). Under Q1 rules (downgrade scoped to criterion
claims), C's corrections become effective at ~$0.0002/claim. The spike found
zero cases where a profile-cited enrichment correction was itself wrong.

## Recommendation (OQ1 resolution)

**Kind-routed Exa validator** behind the single `ClaimValidator` seam:

- **Criterion (and future D6 requirement) claims → A (deep-reasoning)**:
  drop-gating needs independent, multi-source evidence (A: 76% independent);
  A was the only mechanism consistently right on the utility-class criteria;
  its hedge-toward-unverifiable failure mode is drop-safe. $0.015/claim.
- **Enrichment claims → C (contents + local judge)**: the profile is the source
  of truth for profile-shaped cells; 90% settle at ~1/75th the cost of A;
  requires Q1 ratification to be effective (else its refutations downgrade).
- **B is dropped**: as built it adds nothing over A+C, and its errors
  (utility conflation, tolerance misses) live in a judge prompt that would need
  its own calibration spike to trust for drop-gating.

Blended cost at run-3 shape (18 criterion + 23 enrichment claims):
~$0.28/run vs ~$0.49 sonar — cheaper, and materially more correct on both
strata. Latency: criterion 6.7s vs sonar ~10s+; enrichment 2.7s.

This is still a full Perplexity swap (D4 as ratified) — the routing is internal
to the Exa validator, not a hybrid with a second provider.

## Loose ends carried to the plan

- A's JSON `output.content` arrives as a string — parse + Zod-validate locally.
- The `costDollars.total` field prices each call — feed `exaCostUsd` from it.
- Duration-tolerance semantics (±1y vs ±20%) belong in one shared prompt
  fragment used by both routes; the ambiguity of "Total Experience" strings
  belongs in the D6 intake prompt's enrichment definitions.
- Deep search (`type: "deep"`, $0.012) was not run: deep-reasoning already sits
  at Sonar cost-parity and the marginal $0.003/claim is noise at run scale.
  Bench it only if criterion-route cost ever matters.
